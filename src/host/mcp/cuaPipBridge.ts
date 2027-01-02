// ============================================================================
// cua-driver Live PiP Bridge — Default-path projection for raw mcp__cua-driver__*
//
// Today, default production Computer Use runs raw mcp__cua-driver__* calls
// (CODE_AGENT_CUA_STATE_V2 is off), which never create a SurfaceExecution
// session. This bridge tracks active desktop targets (conversationId, pid,
// windowId, appName, stepSummary) and:
//   1. Broadcasts lightweight state messages over IPC_CHANNELS.SURFACE_LIVE_FRAME
//      so useSurfaceExecutionPip opens immediately with app name, step narration,
//      and elapsed timer even before the first JPEG frame arrives.
//   2. Starts/retargets/stops SurfaceLiveStreamService's decoupled computer
//      window stream whenever windowId is known (independent of capture_mode).
//   3. Cleans up immediately on end_session, terminal SurfaceExecution events,
//      or an idle watchdog timeout when a run ends without end_session.
// ============================================================================

import { IPC_CHANNELS } from '../../shared/ipc';
import type { SurfaceSessionStateV1 } from '../../shared/contract/surfaceExecution';
import { broadcastToRenderer } from '../platform/windowBridge';
import { createLogger } from '../services/infra/logger';
import { narrateCuaToolCall } from './cuaNarration';

const logger = createLogger('CuaPipBridge');

const MAX_APPS = 64;
const MAX_SESSIONS = 16;
const DEFAULT_IDLE_TIMEOUT_MS = 90_000;
const CUA_PIP_SESSION_PREFIX = 'cua_live_';

/** Read-only discovery tools that refresh metadata but do not open PiP on their own. */
const DISCOVERY_ONLY_TOOLS = new Set([
  'list_apps',
  'list_windows',
  'get_screen_size',
  'get_cursor_position',
  'check_permissions',
]);

export interface CuaPipSessionSnapshot {
  surfaceSessionId: string;
  conversationId: string;
  runId: string;
  agentId: string;
  pid?: number;
  windowId?: number;
  appName?: string;
  bundleId?: string;
  stepSummary?: string;
  state: SurfaceSessionStateV1;
  startedAt: number;
  updatedAt: number;
}

export interface CuaPipStateMessage {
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

export interface CuaPipCallInput {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  conversationId?: string;
  runId?: string;
  agentId?: string;
}

export interface CuaPipResultInput extends CuaPipCallInput {
  output: string;
  structured?: unknown;
}

export interface CuaPipEndInput {
  conversationId: string;
  runId?: string;
  agentId?: string;
  state?: 'completed' | 'failed';
}

export interface CuaPipStreamController {
  start(request: {
    version: 1;
    conversationId: string;
    surfaceSessionId: string;
    maxWidth?: number;
    maxHeight?: number;
  }): Promise<unknown>;
  stop(surfaceSessionId: string): Promise<unknown>;
}

interface CuaPipBridgeOptions {
  publish?: (message: CuaPipStateMessage) => void;
  streamController?: () => Promise<CuaPipStreamController>;
  idleTimeoutMs?: number;
  now?: () => number;
  narrate?: typeof narrateCuaToolCall;
}

interface TrackedSession {
  snapshot: CuaPipSessionSnapshot;
  streamedWindowKey: string | null;
  idleTimer: NodeJS.Timeout | null;
}

function normalizeId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 512 ? trimmed : undefined;
}

function normalizePid(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function normalizeWindowId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function sanitizeKeySegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 96);
}

function buildSurfaceSessionId(conversationId: string, runId: string): string {
  return `${CUA_PIP_SESSION_PREFIX}${sanitizeKeySegment(conversationId)}_${sanitizeKeySegment(runId)}`;
}

function tryParseObject(output: string): Record<string, unknown> | null {
  const trimmed = output.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function evictOldest<K, V>(map: Map<K, V>, max: number, onEvict?: (value: V) => void): void {
  while (map.size > max) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) break;
    const value = map.get(oldestKey);
    map.delete(oldestKey);
    if (value !== undefined) onEvict?.(value);
  }
}

function stripCuaToolPrefix(rawToolName: string): string {
  return rawToolName.replace(/^mcp_+/, '').replace(/^cua-driver_+/, '');
}

function toStateMessage(snapshot: CuaPipSessionSnapshot): CuaPipStateMessage {
  return {
    version: 1,
    kind: 'cua-pip-state',
    conversationId: snapshot.conversationId,
    surfaceSessionId: snapshot.surfaceSessionId,
    runId: snapshot.runId,
    agentId: snapshot.agentId,
    surface: 'computer',
    state: snapshot.state,
    ...(snapshot.pid !== undefined ? { pid: snapshot.pid } : {}),
    ...(snapshot.windowId !== undefined ? { windowId: snapshot.windowId } : {}),
    ...(snapshot.appName ? { appName: snapshot.appName } : {}),
    ...(snapshot.bundleId ? { bundleId: snapshot.bundleId } : {}),
    ...(snapshot.stepSummary ? { stepSummary: snapshot.stepSummary } : {}),
    startedAt: snapshot.startedAt,
    updatedAt: snapshot.updatedAt,
  };
}

export interface CuaPipBridge {
  noteCall(input: CuaPipCallInput): void;
  recordResult(input: CuaPipResultInput): void;
  endSession(input: CuaPipEndInput): void;
  getActiveSession(surfaceSessionId: string): CuaPipSessionSnapshot | undefined;
  reset(): void;
}

export function createCuaPipBridge(options: CuaPipBridgeOptions = {}): CuaPipBridge {
  const publish = options.publish ?? ((message: CuaPipStateMessage) => {
    broadcastToRenderer(IPC_CHANNELS.SURFACE_LIVE_FRAME, message);
  });
  const resolveStream = options.streamController ?? (async () => {
    const mod = await import('../services/surfaceExecution/SurfaceLiveStreamService');
    return mod.getSurfaceLiveStreamService();
  });
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const now = options.now ?? Date.now;
  const narrate = options.narrate ?? narrateCuaToolCall;

  const sessionsById = new Map<string, TrackedSession>();
  const activeSessionIdByConversation = new Map<string, string>();
  const appByPid = new Map<number, { name?: string; bundleId?: string }>();

  const rememberApp = (pidRaw: unknown, nameRaw?: unknown, bundleIdRaw?: unknown): void => {
    const pid = normalizePid(pidRaw);
    if (pid === undefined) return;
    const prev = appByPid.get(pid) ?? {};
    const name = typeof nameRaw === 'string' && nameRaw.trim() ? nameRaw.trim() : prev.name;
    const bundleId = typeof bundleIdRaw === 'string' && bundleIdRaw.trim()
      ? bundleIdRaw.trim()
      : prev.bundleId;
    appByPid.delete(pid);
    appByPid.set(pid, { ...(name ? { name } : {}), ...(bundleId ? { bundleId } : {}) });
    evictOldest(appByPid, MAX_APPS);
  };

  const emitState = (snapshot: CuaPipSessionSnapshot): void => {
    try {
      publish(toStateMessage(snapshot));
    } catch (error) {
      logger.warn('Failed to publish CUA PiP state', {
        conversationId: snapshot.conversationId,
        surfaceSessionId: snapshot.surfaceSessionId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const stopStreamFor = (surfaceSessionId: string): void => {
    void resolveStream()
      .then((stream) => stream.stop(surfaceSessionId))
      .catch((error) => {
        logger.warn('Failed to stop CUA PiP live stream', {
          surfaceSessionId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const syncStreamFor = (tracked: TrackedSession): void => {
    const { snapshot } = tracked;
    if (snapshot.state === 'completed' || snapshot.state === 'failed') return;
    if (snapshot.windowId === undefined) return;
    const nextKey = `${snapshot.pid ?? ''}:${snapshot.windowId}`;
    if (tracked.streamedWindowKey === nextKey) return;
    tracked.streamedWindowKey = nextKey;
    void resolveStream()
      .then((stream) => stream.start({
        version: 1,
        conversationId: snapshot.conversationId,
        surfaceSessionId: snapshot.surfaceSessionId,
      }))
      .catch((error) => {
        logger.warn('Failed to start CUA PiP live stream', {
          conversationId: snapshot.conversationId,
          surfaceSessionId: snapshot.surfaceSessionId,
          windowId: snapshot.windowId,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const clearIdleTimer = (tracked: TrackedSession): void => {
    if (tracked.idleTimer) {
      clearTimeout(tracked.idleTimer);
      tracked.idleTimer = null;
    }
  };

  const armIdleTimer = (tracked: TrackedSession): void => {
    clearIdleTimer(tracked);
    if (idleTimeoutMs <= 0) return;
    tracked.idleTimer = setTimeout(() => {
      closeTracked(tracked.snapshot.surfaceSessionId, 'completed');
    }, idleTimeoutMs);
    tracked.idleTimer.unref?.();
  };

  const closeTracked = (surfaceSessionId: string, state: 'completed' | 'failed'): void => {
    const tracked = sessionsById.get(surfaceSessionId);
    if (!tracked) return;
    clearIdleTimer(tracked);
    sessionsById.delete(surfaceSessionId);
    if (activeSessionIdByConversation.get(tracked.snapshot.conversationId) === surfaceSessionId) {
      activeSessionIdByConversation.delete(tracked.snapshot.conversationId);
    }
    const terminal: CuaPipSessionSnapshot = {
      ...tracked.snapshot,
      state,
      updatedAt: now(),
    };
    if (tracked.streamedWindowKey !== null) {
      tracked.streamedWindowKey = null;
      stopStreamFor(surfaceSessionId);
    }
    emitState(terminal);
  };

  const resolveAppInfo = (
    args: Record<string, unknown>,
    pid: number | undefined,
    narration: { targetContext?: { label?: string; iconHint?: string } },
  ): { appName?: string; bundleId?: string } => {
    const fromCache = pid !== undefined ? appByPid.get(pid) : undefined;
    const argName = typeof args.name === 'string' && args.name.trim()
      ? args.name.trim()
      : typeof args.app === 'string' && args.app.trim()
        ? args.app.trim()
        : undefined;
    const argBundle = typeof args.bundle_id === 'string' && args.bundle_id.trim()
      ? args.bundle_id.trim()
      : undefined;
    const appName = argName ?? fromCache?.name ?? narration.targetContext?.label;
    const bundleId = argBundle ?? fromCache?.bundleId ?? narration.targetContext?.iconHint;
    return {
      ...(appName ? { appName } : {}),
      ...(bundleId ? { bundleId } : {}),
    };
  };

  const ensureSession = (input: CuaPipCallInput): TrackedSession | null => {
    const conversationId = normalizeId(input.conversationId);
    if (!conversationId) return null;
    const runId = normalizeId(input.runId) ?? 'default';
    const agentId = normalizeId(input.agentId) ?? 'primary';
    const surfaceSessionId = buildSurfaceSessionId(conversationId, runId);

    const prevId = activeSessionIdByConversation.get(conversationId);
    if (prevId && prevId !== surfaceSessionId) {
      closeTracked(prevId, 'completed');
    }

    let tracked = sessionsById.get(surfaceSessionId);
    const ts = now();
    if (!tracked) {
      tracked = {
        snapshot: {
          surfaceSessionId,
          conversationId,
          runId,
          agentId,
          state: 'running',
          startedAt: ts,
          updatedAt: ts,
        },
        streamedWindowKey: null,
        idleTimer: null,
      };
      sessionsById.set(surfaceSessionId, tracked);
      activeSessionIdByConversation.set(conversationId, surfaceSessionId);
      evictOldest(sessionsById, MAX_SESSIONS, (evicted) => {
        clearIdleTimer(evicted);
        if (evicted.streamedWindowKey !== null) stopStreamFor(evicted.snapshot.surfaceSessionId);
        if (activeSessionIdByConversation.get(evicted.snapshot.conversationId) === evicted.snapshot.surfaceSessionId) {
          activeSessionIdByConversation.delete(evicted.snapshot.conversationId);
        }
      });
    } else {
      tracked.snapshot.agentId = agentId;
      tracked.snapshot.updatedAt = ts;
    }
    return tracked;
  };

  const noteCall = (input: CuaPipCallInput): void => {
    const bareTool = stripCuaToolPrefix(input.toolName);
    const conversationId = normalizeId(input.conversationId);
    if (!conversationId) return;

    if (bareTool === 'end_session') {
      endSession({
        conversationId,
        runId: normalizeId(input.runId),
        agentId: normalizeId(input.agentId),
        state: 'completed',
      });
      return;
    }

    if (DISCOVERY_ONLY_TOOLS.has(bareTool)) return;

    const tracked = ensureSession(input);
    if (!tracked) return;

    const narration = narrate(bareTool, input.args);
    const pid = normalizePid(input.args.pid);
    const windowId = normalizeWindowId(input.args.window_id);
    const appInfo = resolveAppInfo(input.args, pid ?? tracked.snapshot.pid, narration);

    if (pid !== undefined) {
      if (tracked.snapshot.pid !== undefined && tracked.snapshot.pid !== pid && windowId === undefined) {
        tracked.snapshot.windowId = undefined;
      }
      tracked.snapshot.pid = pid;
    }
    if (windowId !== undefined) tracked.snapshot.windowId = windowId;
    if (appInfo.appName) tracked.snapshot.appName = appInfo.appName;
    if (appInfo.bundleId) tracked.snapshot.bundleId = appInfo.bundleId;
    if (narration.shortDescription) tracked.snapshot.stepSummary = narration.shortDescription;
    tracked.snapshot.state = 'running';
    tracked.snapshot.updatedAt = now();

    armIdleTimer(tracked);
    emitState(tracked.snapshot);
    syncStreamFor(tracked);
  };

  const recordResult = (input: CuaPipResultInput): void => {
    const bareTool = stripCuaToolPrefix(input.toolName);
    const parsedOutput = input.output ? tryParseObject(input.output) : null;
    const structured = input.structured && typeof input.structured === 'object'
      ? (input.structured as Record<string, unknown>)
      : null;

    if (bareTool === 'list_apps') {
      const apps = structured && Array.isArray(structured.apps)
        ? structured.apps
        : parsedOutput && Array.isArray(parsedOutput.apps)
          ? parsedOutput.apps
          : Array.isArray(parsedOutput)
            ? parsedOutput
            : null;
      if (apps) {
        for (const app of apps) {
          if (app && typeof app === 'object') {
            const rec = app as Record<string, unknown>;
            rememberApp(rec.pid, rec.name, rec.bundle_id);
          }
        }
      }
      return;
    }

    if (bareTool === 'list_windows') {
      const wins = structured && Array.isArray(structured.windows)
        ? structured.windows
        : parsedOutput && Array.isArray(parsedOutput.windows)
          ? parsedOutput.windows
          : null;
      if (wins) {
        for (const w of wins) {
          if (w && typeof w === 'object') {
            const rec = w as Record<string, unknown>;
            rememberApp(rec.pid, rec.app_name, rec.bundle_id);
          }
        }
      }
      return;
    }

    if (bareTool === 'launch_app') {
      const pid = normalizePid(structured?.pid ?? parsedOutput?.pid);
      const windowId = normalizeWindowId(structured?.window_id ?? parsedOutput?.window_id);
      const appName = (typeof input.args.name === 'string' && input.args.name.trim())
        || (typeof input.args.app === 'string' && input.args.app.trim())
        || (typeof structured?.name === 'string' && structured.name.trim())
        || (typeof parsedOutput?.name === 'string' && parsedOutput.name.trim())
        || undefined;
      const bundleId = (typeof input.args.bundle_id === 'string' && input.args.bundle_id.trim())
        || (typeof structured?.bundle_id === 'string' && structured.bundle_id.trim())
        || (typeof parsedOutput?.bundle_id === 'string' && parsedOutput.bundle_id.trim())
        || undefined;
      rememberApp(pid, appName, bundleId);

      const conversationId = normalizeId(input.conversationId);
      if (!conversationId) return;
      const tracked = ensureSession(input);
      if (!tracked) return;
      let changed = false;
      if (pid !== undefined && tracked.snapshot.pid !== pid) {
        tracked.snapshot.pid = pid;
        changed = true;
      }
      if (windowId !== undefined && tracked.snapshot.windowId !== windowId) {
        tracked.snapshot.windowId = windowId;
        changed = true;
      }
      if (appName && tracked.snapshot.appName !== appName) {
        tracked.snapshot.appName = appName;
        changed = true;
      }
      if (bundleId && tracked.snapshot.bundleId !== bundleId) {
        tracked.snapshot.bundleId = bundleId;
        changed = true;
      }
      if (changed) {
        tracked.snapshot.updatedAt = now();
        armIdleTimer(tracked);
        emitState(tracked.snapshot);
        syncStreamFor(tracked);
      }
    }
  };

  const endSession = (input: CuaPipEndInput): void => {
    const conversationId = normalizeId(input.conversationId);
    if (!conversationId) return;
    const runId = normalizeId(input.runId);
    const state = input.state ?? 'completed';
    if (runId) {
      closeTracked(buildSurfaceSessionId(conversationId, runId), state);
      return;
    }
    const activeId = activeSessionIdByConversation.get(conversationId);
    if (activeId) closeTracked(activeId, state);
  };

  const getActiveSession = (surfaceSessionId: string): CuaPipSessionSnapshot | undefined => {
    const tracked = sessionsById.get(surfaceSessionId);
    if (!tracked) return undefined;
    if (tracked.snapshot.state === 'completed' || tracked.snapshot.state === 'failed') return undefined;
    return { ...tracked.snapshot };
  };

  const reset = (): void => {
    for (const tracked of sessionsById.values()) {
      clearIdleTimer(tracked);
      if (tracked.streamedWindowKey !== null) stopStreamFor(tracked.snapshot.surfaceSessionId);
    }
    sessionsById.clear();
    activeSessionIdByConversation.clear();
    appByPid.clear();
  };

  return { noteCall, recordResult, endSession, getActiveSession, reset };
}

const defaultBridge = createCuaPipBridge();

export function noteCuaPipCall(input: CuaPipCallInput): void {
  defaultBridge.noteCall(input);
}

export function recordCuaPipResult(input: CuaPipResultInput): void {
  defaultBridge.recordResult(input);
}

export function endCuaPipSession(input: CuaPipEndInput): void {
  defaultBridge.endSession(input);
}

export function getActiveCuaPipSession(surfaceSessionId: string): CuaPipSessionSnapshot | undefined {
  return defaultBridge.getActiveSession(surfaceSessionId);
}
