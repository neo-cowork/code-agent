import { resolveBrowserProvider } from '../../services/infra/browserProvider';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BROWSER_HOST_TIMEOUTS as limits } from '../../../shared/constants/timeouts';
import { getUserDataPath } from '../../platform/appPaths';
import { createLogger } from '../../services/infra/logger';
import { prepareAsset } from './assetBridge';
import { ASSET, BROWSER_HOST_BUNDLE, VERSION, type BrowserOperations, type BrowserResult, type BrowserRequest, type ChildMessage, type ParentMessage } from './protocol';

const moduleDir = typeof __dirname === 'string' ? __dirname : path.dirname(fileURLToPath(import.meta.url));
const logger = createLogger('BrowserHost');
const queue = new Set<() => void>();
let busy = false;

function childEnvironment(): NodeJS.ProcessEnv {
  const allowed = new Set([
    'PATH', 'HOME', 'USERPROFILE', 'LOCALAPPDATA', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR',
    'LANG', 'LC_ALL', 'TZ', 'XDG_CACHE_HOME', 'PLAYWRIGHT_BROWSERS_PATH', 'AGENT_NEO_RESOURCE_DIR',
  ]);
  return Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    allowed.has(process.platform === 'win32' ? key.toUpperCase() : key) || /^AGENT_NEO_.*RUNTIME.*(?:ROOT|MANIFEST)$/.test(key)));
}

function isRuntimeSummary(value: BrowserResult): value is BrowserOperations['runtimeSmoke']['result'] {
  return !!value && typeof value === 'object' && !Buffer.isBuffer(value)
    && typeof value.attempted === 'boolean' && typeof value.passed === 'boolean'
    && (value.skipped === undefined || typeof value.skipped === 'boolean')
    && Array.isArray(value.failures) && value.failures.every(item => typeof item === 'string')
    && Array.isArray(value.checks) && value.checks.every(item => typeof item === 'string');
}

function isVisualSummary(value: BrowserResult): value is BrowserOperations['visualSmoke']['result'] {
  if (!isRuntimeSummary(value)) return false;
  if (!('diagnostics' in value) || value.diagnostics === undefined) return true;
  const diagnostics = value.diagnostics;
  return !!diagnostics && typeof diagnostics === 'object' && !Array.isArray(diagnostics)
    && (!('viewports' in diagnostics) || Array.isArray(diagnostics.viewports))
    && (!('interactions' in diagnostics) || diagnostics.interactions === undefined || Array.isArray(diagnostics.interactions));
}

function validResult(operation: BrowserRequest['operation'], value: BrowserResult): boolean {
  switch (operation) {
    case 'htmlToPdf': return Buffer.isBuffer(value);
    case 'artifactPreviewHealth': return isPreviewSummary(value);
    case 'visualSmoke': return isVisualSummary(value);
    case 'runtimeSmoke':
    case 'lightPlayabilitySmoke': return isRuntimeSummary(value);
  }
}

function isPreviewSummary(value: BrowserResult): value is BrowserOperations['artifactPreviewHealth']['result'] {
  return !!value && typeof value === 'object' && 'findings' in value && isRuntimeSummary(value)
    && (value.checkerFailed === undefined || typeof value.checkerFailed === 'boolean')
    && (value.route === undefined || typeof value.route === 'string')
    && Array.isArray(value.findings) && value.findings.every(item =>
      item && typeof item.code === 'string' && typeof item.message === 'string');
}

// Only the parent sees the provider setting. A rejected one travels to the child, where the
// smoke reports it as a failure. A thrown error here would read as an unavailable browser.
function resolveSmokeProvider(): BrowserRequest['smokeResolution'] {
  try {
    return resolveBrowserProvider();
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function execute(request: BrowserRequest, signal: AbortSignal, renewSmokeTimer: () => void): Promise<BrowserResult> {
  return new Promise((resolve, reject) => {
    if (Date.now() >= request.deadline) return reject(new Error('host-timeout', { cause: 'queue' }));
    const startedAt = Date.now();
    const child = fork(path.join(moduleDir, BROWSER_HOST_BUNDLE), [], {
      execPath: process.execPath,
      execArgv: [],
      serialization: 'advanced',
      env: childEnvironment(),
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const { requestId } = request;
    let result: BrowserResult | undefined;
    let failure: string | undefined;
    let detail: string | undefined;
    let visualLoadReason: string | undefined;
    let started = false;
    let asked = false;
    let preparing = false;
    let escalation: NodeJS.Timeout | undefined;

    function terminate() {
      child.kill('SIGTERM');
      escalation = setTimeout(() => child.kill('SIGKILL'), limits.terminateGrace);
    }

    function crash() {
      if (escalation) return;
      failure = 'host-crashed';
      terminate();
    }

    function send(message: ParentMessage) {
      if (!child.connected) return;
      child.send(message, (error) => { if (error) crash(); });
    }

    function cancel() {
      if (escalation) return;
      failure = signal.reason === 'host-timeout' ? 'host-timeout' : 'host-cancelled';
      escalation = setTimeout(terminate, limits.cancelGrace);
      send({ type: 'cancel', requestId });
    }

    signal.addEventListener('abort', cancel, { once: true });
    child.on('message', (message: ChildMessage) => {
      if (failure || result) return;
      if (message.type === 'ready') {
        if (started || message.version !== VERSION) return crash();
        started = true;
        send(request);
        return;
      }
      if (!started || message.requestId !== requestId) return crash();
      switch (message.type) {
        case 'prepare':
          if (asked || message.assetId !== ASSET) return crash();
          asked = true;
          preparing = true;
          renewSmokeTimer();
          void prepareAsset(message.assetId).then((available) => {
            if (failure || result) return;
            preparing = false;
            renewSmokeTimer();
            send({ type: 'prepared', requestId, available });
          });
          break;
        case 'result':
          if (!validResult(request.operation, message.value)) return crash();
          result = message.value;
          break;
        case 'error':
          failure = message.code;
          detail = message.detail;
          visualLoadReason = message.visualLoadReason;
          break;
        default:
          crash();
      }
    });
    child.on('error', crash);
    child.once('disconnect', () => {
      if (!result && !failure) crash();
    });
    // close follows exit (or failed spawn) and IPC closure. Never release the slot on a message.
    child.once('close', (code, exitSignal) => {
      logger.info('Browser job settled', { operation: request.operation, durationMs: Date.now() - startedAt, childPid: child.pid });
      clearTimeout(escalation);
      signal.removeEventListener('abort', cancel);
      if (failure || code !== 0 || !result) {
        const reason = failure ?? 'host-crashed';
        logger.warn('Browser job failed', { operation: request.operation, reason, detail, code, exitSignal });
        const cause = reason === 'host-timeout' && preparing ? 'asset-preparation' : visualLoadReason;
        reject(new Error(reason, cause ? { cause } : undefined));
      } else resolve(result);
    });
  });
}

interface JobOptions {
  signal?: AbortSignal;
  deadline?: number;
  interactionBudgetMs?: number;
}

export function runBrowserJob<K extends keyof BrowserOperations>(
  operation: K,
  payload: BrowserOperations[NoInfer<K>]['payload'],
  options?: JobOptions,
): Promise<BrowserOperations[K]['result']>;
export function runBrowserJob(
  operation: BrowserRequest['operation'],
  payload: BrowserRequest['payload'],
  { signal, deadline: absoluteDeadline, interactionBudgetMs = 0 }: JobOptions = {},
): Promise<BrowserResult> {
  const smoke = operation !== 'htmlToPdf' && operation !== 'artifactPreviewHealth';
  // Explicit deadlines and PDF/preview retain their end-to-end limit. For default
  // smoke jobs bound queueing, one asset preparation and execution separately.
  const renew = smoke && absoluteDeadline === undefined;
  const duration = Math.min(0x7fffffff, limits.job + (operation === 'visualSmoke' ? interactionBudgetMs : 0));
  let deadline = absoluteDeadline ?? Date.now() + duration;
  if (signal?.aborted) return Promise.reject(new Error('host-cancelled'));
  if (!Number.isFinite(deadline) || deadline <= Date.now()) return Promise.reject(new Error('host-timeout'));
  const controller = new AbortController();
  return new Promise<BrowserResult>((resolve, reject) => {
    function stop(reason: string) {
      if (queue.delete(start)) {
        cleanup();
        reject(new Error(reason, { cause: 'queue' }));
      } else {
        controller.abort(reason);
      }
    }
    const timer = setTimeout(() => stop('host-timeout'), deadline - Date.now());
    function renewSmokeTimer() {
      if (!renew) return;
      deadline = Date.now() + duration;
      timer.refresh();
    }
    const abort = () => stop('host-cancelled');
    signal?.addEventListener('abort', abort, { once: true });
    function cleanup() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    // Reading the paths can throw. Async turns that into a rejection,
    // so start() always reaches the cleanup that releases the serial slot.
    async function runRequest() {
      const request = {
        type: 'request', version: VERSION, requestId: randomUUID(), operation, payload, deadline,
        smokeResolution: smoke ? resolveSmokeProvider() : undefined,
        resolver: {
          cwd: process.cwd(), dirname: moduleDir, userDataPath: getUserDataPath(),
          resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
          allowBareModule: true,
        },
      } as BrowserRequest;
      return execute(request, controller.signal, renewSmokeTimer);
    }
    function start() {
      queue.delete(start);
      busy = true;
      renewSmokeTimer();
      runRequest().then(resolve, reject).finally(() => {
        cleanup();
        busy = false;
        queue.values().next().value?.();
      });
    }
    if (busy) queue.add(start);
    else start();
  });
}
