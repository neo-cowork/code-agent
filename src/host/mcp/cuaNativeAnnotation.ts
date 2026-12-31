import {
  CUA_OBSERVATION_TTL_MS,
  SCREEN_ANNOTATION_FRONT_POLL_MS,
  SCREEN_ANNOTATION_FRONT_WAIT_MS,
} from '../../shared/constants/cuaSensitiveStep';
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
const MAX_PARENT_CHAIN_DEPTH = 64;

type RecordValue = Record<string, unknown>;
type Rect = Extract<AnnotationTarget, { ok: true }>['frame'];
export type NativeAnnotationTarget =
  | { ok: true; frame: Rect; bounds: Rect; name?: string; menu?: true; isCurrent: () => boolean }
  | { ok: false; reason: 'missing' | 'stale' | 'wrong_window' | 'no_frame' | 'covered' | 'not_front' };
type Target = { pid?: number; windowId?: number };
type Owner = Pick<CuaDriverCallContext, 'sessionId' | 'runId' | 'agentId'>;
type Identity = { source: 'apps' | 'windows'; name: string };
type LookElement = {
  role?: string;
  name?: string;
  parentIndex?: number;
  frame?: Rect;
};
type Look = {
  generation: string;
  snapshotId: string;
  expiresAt: number;
  bounds?: Rect;
  identity?: Identity;
  elements: Map<number, LookElement | undefined>;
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

const UNSAFE_LABEL_ROLES = new Set([
  'AXSecureTextField',
  'AXTextField',
  'AXTextArea',
  'AXSearchField',
  'AXComboBox',
]);

function elementName(ax: RecordValue, role?: string): string | undefined {
  // Keep a short identifier from this exact look. Never use editable values,
  // secure field labels, or labels on editable roles (cua-driver can backfill
  // label from value).
  const safeRole = role && /^AX\w{1,64}$/.test(role) ? role : undefined;
  if (safeRole && UNSAFE_LABEL_ROLES.has(safeRole)) return safeRole;
  const label = typeof ax.label === 'string' && ax.label.length <= 128 ? ax.label.trim() : '';
  if (!label) return safeRole;
  if (typeof ax.value === 'string' && ax.value.trim() && label === ax.value.trim()) return safeRole;
  return label;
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
      const elements = new Map<number, LookElement | undefined>();
      if (Array.isArray(raw.elements)) {
        for (const element of raw.elements.slice(0, MAX_ELEMENTS_PER_LOOK)) {
          const ax = record(element);
          if (typeof ax?.element_index === 'number' && Number.isSafeInteger(ax.element_index)) {
            if (elements.has(ax.element_index)) {
              elements.set(ax.element_index, undefined);
            } else {
              const role = typeof ax.role === 'string' && ax.role.trim() ? ax.role.trim() : undefined;
              const parentIndex = typeof ax.parent_index === 'number' && Number.isSafeInteger(ax.parent_index)
                ? ax.parent_index
                : undefined;
              elements.set(ax.element_index, {
                role,
                name: elementName(ax, role),
                parentIndex,
                frame: rect(ax.frame, true),
              });
            }
          }
        }
      }
      entry.look = {
        generation, snapshotId: raw.snapshot_id, expiresAt: Date.now() + CUA_OBSERVATION_TTL_MS,
        bounds: rect(raw.window_bounds), identity, elements,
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

function resolveMenuBarItem(
  elements: Map<number, LookElement | undefined>,
  elementIndex: number,
): { kind: 'none' } | { kind: 'loop' } | { kind: 'menu'; frame?: Rect; name?: string } {
  let currentIndex: number | undefined = elementIndex;
  const visited = new Set<number>();
  let outermost: LookElement | undefined;
  for (let step = 0; step < MAX_PARENT_CHAIN_DEPTH && currentIndex !== undefined; step += 1) {
    if (visited.has(currentIndex)) return { kind: 'loop' };
    const el = elements.get(currentIndex);
    if (!el) break;
    visited.add(currentIndex);
    if (el.role === 'AXMenuBarItem') outermost = el;
    currentIndex = el.parentIndex;
  }
  if (currentIndex !== undefined && visited.has(currentIndex)) return { kind: 'loop' };
  if (!outermost) return { kind: 'none' };
  return { kind: 'menu', frame: outermost.frame, name: outermost.name };
}

function isAppActive(apps: RecordValue[], pid: number): boolean {
  return apps.some((app) => app.pid === pid && app.active === true);
}

function waitWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function readNativeAnnotationTarget(
  context: CuaDriverCallContext, pid: number, windowId: number, elementIndex: number,
): Promise<NativeAnnotationTarget> {
  const session = sessions.get(context.sessionId);
  const key = lookKey(context, { pid, windowId });
  const look = session?.looks.get(key)?.look;
  const stale = { ok: false, reason: 'stale' } as const;
  if (!look?.bounds || !look.identity || !session) return stale;
  const lookBounds = look.bounds;
  const lookIdentity = look.identity;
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
  const verifyWindowAndIdentity = async (): Promise<
    | { ok: true; windows: RecordValue[]; window: RecordValue; bounds: Rect; apps?: RecordValue[] }
    | { ok: false; reason: 'stale' | 'wrong_window' }
  > => {
    const windows = await list('list_windows', { on_screen_only: false });
    if (!isCurrent() || !windows) return stale;
    const window = windows.find((item) => item.pid === pid && item.window_id === windowId);
    if (!window || !visible(window)) return wrongWindow();
    const bounds = rect(window.bounds);
    if (!bounds) {
      if (isCurrent()) session.looks.delete(key);
      return stale;
    }
    if (lookBounds.x !== bounds.x || lookBounds.y !== bounds.y
      || lookBounds.width !== bounds.width || lookBounds.height !== bounds.height) {
      if (isCurrent()) session.looks.delete(key);
      return stale;
    }
    let apps: RecordValue[] | undefined;
    let name: unknown;
    if (lookIdentity.source === 'windows') {
      name = window.app_name;
    } else {
      const fetched = await list('list_apps', {});
      if (!isCurrent()) return stale;
      apps = fetched ?? undefined;
      name = fetched?.find((app) => app.pid === pid)?.name;
    }
    if (!isCurrent()) return stale;
    if (typeof name !== 'string' || name.trim() !== lookIdentity.name) return wrongWindow();
    return { ok: true, windows, window, bounds, apps };
  };

  try {
    const checked = await verifyWindowAndIdentity();
    if (!checked.ok) return checked;
    if (!look.elements.has(elementIndex)) return { ok: false, reason: 'missing' };
    const targetElement = look.elements.get(elementIndex);
    if (!targetElement) return { ok: false, reason: 'no_frame' };

    const menuResolved = resolveMenuBarItem(look.elements, elementIndex);
    if (menuResolved.kind === 'loop') return { ok: false, reason: 'no_frame' };
    if (menuResolved.kind === 'menu') {
      if (!menuResolved.frame) return { ok: false, reason: 'no_frame' };
      const initialApps = checked.apps ?? await list('list_apps', {});
      if (!isCurrent() || !initialApps) return stale;
      let active = isAppActive(initialApps, pid);
      let waited = false;
      const deadline = Date.now() + SCREEN_ANNOTATION_FRONT_WAIT_MS;
      while (!active) {
        if (!isCurrent()) return stale;
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        waited = true;
        const slept = await waitWithAbort(
          Math.min(SCREEN_ANNOTATION_FRONT_POLL_MS, remaining),
          context.abortSignal,
        );
        if (!slept || !isCurrent()) return stale;
        const polledApps = await list('list_apps', {});
        if (!isCurrent() || !polledApps) return stale;
        active = isAppActive(polledApps, pid);
      }
      if (!isCurrent()) return stale;
      if (!active) return { ok: false, reason: 'not_front' };
      if (waited) {
        const rechecked = await verifyWindowAndIdentity();
        if (!rechecked.ok) return rechecked;
        const latestApps = rechecked.apps ?? await list('list_apps', {});
        if (!isCurrent() || !latestApps) return stale;
        if (!isAppActive(latestApps, pid)) return { ok: false, reason: 'not_front' };
      }
      if (!isCurrent()) return stale;
      // Consume the look before drawing. A new look or action while the bridge
      // waits for its acknowledgement also invalidates any verbal directions.
      const consumed = { target: { pid, windowId } };
      session.looks.set(key, consumed);
      return {
        ok: true,
        frame: menuResolved.frame,
        bounds: lookBounds,
        name: menuResolved.name,
        menu: true,
        isCurrent: () => isLive() && session.looks.get(key) === consumed,
      };
    }

    const frame = targetElement.frame;
    if (!frame) return { ok: false, reason: 'no_frame' };
    const centerX = frame.x + frame.width / 2;
    const centerY = frame.y + frame.height / 2;
    if (!contains(checked.bounds, centerX, centerY)) return { ok: false, reason: 'no_frame' };
    const z = checked.window.z_index;
    if (finite(z) && checked.windows.some((other) => {
      if (other.window_id === windowId && other.pid === pid) return false;
      const otherBounds = rect(other.bounds);
      return visible(other) && finite(other.z_index) && other.z_index > z
        && !!otherBounds && contains(otherBounds, centerX, centerY);
    })) return { ok: false, reason: 'covered' };
    if (!isCurrent()) return stale;
    // Consume the look before drawing. A new look or action while the bridge
    // waits for its acknowledgement also invalidates any verbal directions.
    const consumed = { target: { pid, windowId } };
    session.looks.set(key, consumed);
    return {
      ok: true,
      frame,
      bounds: checked.bounds,
      name: targetElement.name,
      isCurrent: () => isLive() && session.looks.get(key) === consumed,
    };
  } catch {
    return stale;
  }
}
