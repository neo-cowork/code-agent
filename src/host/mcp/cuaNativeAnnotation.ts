import { CUA_OBSERVATION_TTL_MS } from '../../shared/constants/cuaSensitiveStep';
import { MCP_TIMEOUTS } from '../../shared/constants/timeouts';
import type { ToolResult } from '../../shared/contract';
import { parseCuaAppRecords } from '../permissions/cuaAppTarget';
import { CUA_READONLY_TOOLS } from './cuaSessionLock';
import type { AnnotationTarget, CuaDriverCallContext } from './cuaStateAdapter';
import type { MCPToolCallOptions } from './mcpClientHelpers';
import { CUA_DRIVER_SERVER_NAME } from './types';

const MAX_SESSIONS = 32;
const MAX_LOOKS_PER_SESSION = 4;
const MAX_NAMES_PER_SESSION = 256;
const MAX_ELEMENTS_PER_LOOK = 4096;

type RecordValue = Record<string, unknown>;
type Rect = Extract<AnnotationTarget, { ok: true }>['frame'];
type Target = { pid?: number; windowId?: number };
type Owner = Pick<CuaDriverCallContext, 'sessionId' | 'runId' | 'agentId'>;
type Identity = { source: 'apps' | 'windows'; name: string };
type ObservedControl = { frame: Rect; name?: string };
type Look = {
  generation: string;
  snapshotId: string;
  expiresAt: number;
  bounds?: Rect;
  identity?: Identity;
  controls: Map<number, ObservedControl | undefined>;
};
type Session = {
  looks: Map<string, { target: Target; look?: Look }>;
  names: Map<string, string>;
};

const sessions = new Map<string, Session>();
// Only in-flight calls live here, not action history. Delivery failures are also
// invalidating: the driver may have accepted input before losing its reply.
const activeActions = new Set<Target>();

function record(value: unknown): RecordValue | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function id(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function rect(value: unknown, element = false): Rect | undefined {
  const raw = record(value);
  if (!raw) return;
  const { x, y } = raw;
  const width = element ? raw.w ?? raw.width : raw.width;
  const height = element ? raw.h ?? raw.height : raw.height;
  if (finite(x) && finite(y) && finite(width) && finite(height) && width > 0 && height > 0) {
    return { x, y, width, height };
  }
}

function observedControl(ax: RecordValue): ObservedControl | undefined {
  const frame = rect(ax.frame, true);
  if (!frame) return;
  // Keep a short identifier from this exact look. Never use editable values.
  const role = typeof ax.role === 'string' && /^AX\w{1,64}$/.test(ax.role) ? ax.role : undefined;
  const label = typeof ax.label === 'string' && ax.label.length <= 128 ? ax.label.trim() : '';
  return { frame, name: label && role !== 'AXSecureTextField' ? label : role };
}

function remember<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
}

function ownerKey(owner: Owner) {
  return [owner.runId, owner.agentId?.trim() || 'primary'];
}

function lookKey(owner: Owner, target: Target): string {
  return JSON.stringify([...ownerKey(owner), target.pid, target.windowId]);
}

function identityKey(owner: Owner, generation: string, pid: number, windowId?: number): string {
  return JSON.stringify([...ownerKey(owner), generation, pid, windowId]);
}

function intersects(a: Target, b: Target): boolean {
  return (!a.pid || !b.pid || a.pid === b.pid) && (!a.windowId || !b.windowId || a.windowId === b.windowId);
}

function invalidate(target: Target) {
  for (const session of sessions.values()) {
    for (const [key, entry] of session.looks) {
      if (intersects(target, entry.target)) session.looks.delete(key);
    }
  }
}

export function resetCuaNativeAnnotation(sessionId: string): void {
  sessions.delete(sessionId);
}

/** Called only at actual native driver delivery, never at click pre-approval. */
export async function trackCuaNativeAnnotation<T extends ToolResult | null>(
  toolName: string, args: RecordValue, context: MCPToolCallOptions | undefined,
  getGeneration: () => string | undefined, deliver: () => Promise<T>,
): Promise<T> {
  const target = { pid: id(args.pid), windowId: id(args.window_id) };
  if (!CUA_READONLY_TOOLS.has(toolName)) {
    invalidate(target);
    activeActions.add(target);
    try {
      return await deliver();
    } finally {
      invalidate(target);
      activeActions.delete(target);
    }
  }
  const isLook = toolName === 'get_window_state' && target.pid !== undefined && target.windowId !== undefined;
  if (!isLook && toolName !== 'list_apps' && toolName !== 'list_windows') return deliver();
  const generation = getGeneration();
  const sessionId = context?.sessionId || context?.cuaTakeover?.sessionId;
  if (isLook) invalidate(target);
  if (!generation || !sessionId) return deliver();
  const owner = { sessionId, runId: context?.cuaTakeover?.runId, agentId: context?.cuaTakeover?.agentId };
  const session: Session = sessions.get(sessionId) ?? { looks: new Map(), names: new Map() };
  remember(sessions, sessionId, session, MAX_SESSIONS);

  const pid = target.pid;
  if (isLook && pid !== undefined) {
    if ([...activeActions].some((action) => intersects(action, target))) return deliver();
    const key = lookKey(owner, target);
    const entry: { target: Target; look?: Look } = { target };
    remember(session.looks, key, entry, MAX_LOOKS_PER_SESSION);
    const windowName = session.names.get(identityKey(owner, generation, pid, target.windowId));
    const appName = session.names.get(identityKey(owner, generation, pid));
    const identity: Identity | undefined = windowName ? { source: 'windows', name: windowName }
      : appName ? { source: 'apps', name: appName } : undefined;
    const result = await deliver();
    const raw = record(result?.metadata?.mcpStructuredContent);
    if (result?.success && !context?.abortSignal?.aborted && generation === getGeneration()
      && typeof raw?.snapshot_id === 'string' && raw.snapshot_id.trim()) {
      const controls: Look['controls'] = new Map();
      if (Array.isArray(raw.elements)) {
        for (const element of raw.elements.slice(0, MAX_ELEMENTS_PER_LOOK)) {
          const ax = record(element);
          if (typeof ax?.element_index === 'number' && Number.isSafeInteger(ax.element_index)) {
            controls.set(ax.element_index, controls.has(ax.element_index) ? undefined : observedControl(ax));
          }
        }
      }
      entry.look = {
        generation, snapshotId: raw.snapshot_id, expiresAt: Date.now() + CUA_OBSERVATION_TTL_MS,
        bounds: rect(raw.window_bounds), identity, controls,
      };
    }
    return result;
  }

  const result = await deliver();
  if (result?.success && !context?.abortSignal?.aborted && generation === getGeneration()) {
    const source = toolName === 'list_apps' ? 'apps' : 'windows';
    const records = parseCuaAppRecords({ output: result.output ?? null, structured: result.metadata?.mcpStructuredContent }, source);
    for (const item of records ?? []) {
      const appPid = id(item.pid);
      const windowId = source === 'windows' ? id(item.window_id) : undefined;
      const name = source === 'apps' ? item.name : item.app_name;
      if (appPid && (source === 'apps' || windowId) && typeof name === 'string' && name.trim()) {
        remember(session.names, identityKey(owner, generation, appPid, windowId), name.trim(), MAX_NAMES_PER_SESSION);
      }
    }
  }
  return result;
}

function visible(window: RecordValue) {
  return window.is_on_screen === true && window.on_current_space !== false;
}

function contains(bounds: Rect, x: number, y: number): boolean {
  return x >= bounds.x && x < bounds.x + bounds.width && y >= bounds.y && y < bounds.y + bounds.height;
}

export async function readNativeAnnotationTarget(
  context: CuaDriverCallContext, pid: number, windowId: number, elementIndex: number,
): Promise<
  | ({ ok: true; bounds: Rect; isCurrent: () => boolean } & ObservedControl)
  | Extract<AnnotationTarget, { ok: false }>
  | { ok: false; reason: 'covered' }
> {
  const session = sessions.get(context.sessionId);
  const key = lookKey(context, { pid, windowId });
  const look = session?.looks.get(key)?.look;
  const stale = { ok: false, reason: 'stale' } as const;
  if (!look?.bounds || !look.identity || !session) return stale;
  const { getMCPClient } = await import('./mcpClient');
  const client = getMCPClient();
  const isLive = () => !context.abortSignal?.aborted && sessions.get(context.sessionId) === session
    && Date.now() <= look.expiresAt
    && client.getServerConnectionGeneration(CUA_DRIVER_SERVER_NAME) === look.generation;
  const isCurrent = () => isLive() && session.looks.get(key)?.look === look;
  if (!isCurrent()) return stale;
  const wrongWindow = () => {
    // Do not let this look become usable again if the window later reappears.
    if (session.looks.get(key)?.look === look) session.looks.delete(key);
    return { ok: false, reason: 'wrong_window' } as const;
  };
  const list = async (tool: 'list_windows' | 'list_apps', args: RecordValue) => {
    const result = await client.callTool(`${context.toolCallId}:annotation:${tool}`, CUA_DRIVER_SERVER_NAME, tool, args, {
      timeoutMs: MCP_TIMEOUTS.TOOL_RETRY, abortSignal: context.abortSignal,
    });
    if (!result.success) return null;
    return parseCuaAppRecords({ output: result.output ?? null, structured: result.metadata?.mcpStructuredContent },
      tool === 'list_windows' ? 'windows' : 'apps');
  };

  try {
    const windows = await list('list_windows', { on_screen_only: false });
    if (!isCurrent() || !windows) return stale;
    const window = windows.find((item) => item.pid === pid && item.window_id === windowId);
    if (!window || !visible(window)) return wrongWindow();
    const bounds = rect(window.bounds);
    const before = look.bounds;
    if (before.x !== bounds?.x || before.y !== bounds.y || before.width !== bounds.width || before.height !== bounds.height) {
      if (isCurrent()) session.looks.delete(key);
      return stale;
    }
    const name = look.identity.source === 'windows' ? window.app_name
      : (await list('list_apps', {}))?.find((app) => app.pid === pid)?.name;
    if (!isCurrent()) return stale;
    if (typeof name !== 'string' || name.trim() !== look.identity.name) return wrongWindow();
    if (!look.controls.has(elementIndex)) return { ok: false, reason: 'missing' };
    const control = look.controls.get(elementIndex);
    if (!control) return { ok: false, reason: 'no_frame' };
    const { frame } = control;
    const centerX = frame.x + frame.width / 2;
    const centerY = frame.y + frame.height / 2;
    if (!contains(bounds, centerX, centerY)) return { ok: false, reason: 'no_frame' };
    const z = window.z_index;
    if (finite(z) && windows.some((other) => {
      if (other.window_id === windowId && other.pid === pid) return false;
      const otherBounds = rect(other.bounds);
      return visible(other) && finite(other.z_index) && other.z_index > z
        && !!otherBounds && contains(otherBounds, centerX, centerY);
    })) return { ok: false, reason: 'covered' };
    // Consume the look before drawing. A new look or action while the bridge
    // waits for its acknowledgement also invalidates any verbal directions.
    const consumed = { target: { pid, windowId } };
    session.looks.set(key, consumed);
    return { ok: true, ...control, bounds, isCurrent: () => isLive() && session.looks.get(key) === consumed };
  } catch {
    return stale;
  }
}
