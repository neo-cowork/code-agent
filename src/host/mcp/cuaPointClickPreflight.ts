import type { Client } from '@modelcontextprotocol/client';
import { CUA_POINT_CLICK_CHECK } from '../../shared/constants';
import type { ToolResult } from '../../shared/contract';
import { createLogger } from '../services/infra/logger';
import { refusedCuaCall } from './cuaAgentCursor';
import { resetCuaNativeAnnotation, trackCuaNativeAnnotation } from './cuaNativeAnnotation';
import { compareCuaPatches, cuaTargetPatch, PATCH_RADIUS_PX } from './cuaTargetPatch';
import { buildCancelledToolResult, type MCPToolCallOptions } from './mcpClientHelpers';
import { CUA_DRIVER_SERVER_NAME } from './types';

const logger = createLogger('CuaPointClickPreflight', { lane: 'mcp' });
const CLICK_TOOLS = new Set(['click', 'double_click', 'right_click']);
const MAX_WINDOWS_PER_SESSION = 4;
const BOUNDS_TOLERANCE_PT = 1;
// Pinned cua-driver crop_png_to_jpeg geometry (zoom.rs / capture_utils.rs).
const ZOOM_PADDING = 0.20;
const ZOOM_MAX_WIDTH = 500;

const CHANGE_MESSAGES = {
  cua_window_gone: 'The window from the last look is no longer present.',
  cua_window_moved_or_resized: 'The window moved or resized since the last look.',
  cua_target_area_changed: 'The area around the click changed since the last look.',
};
type Change = keyof typeof CHANGE_MESSAGES;
type Point = { x: number; y: number };
type Target = Point & { key: string; pid: number; windowId: number };
type Size = { width: number; height: number };
type Bounds = Point & Size;
type Screenshot = Size & { data: string; bounds: Bounds; scale: number };
type Observation = Screenshot | 'image_component_missing' | 'screenshot_frame_missing';
type Session = {
  windows: Map<string, { observation: Observation; runId?: string }>;
  refusals: Map<string, { target: Target; count: number }>;
};
type Call = { toolCallId: string; serverName: string; toolName: string; args: Record<string, unknown> };
type Check = { changed: Change } | { unavailable: string } | { passed: true };

const sessions = new Map<string, Session>();

function isCuaPointClickTool(toolName: string | null): toolName is string {
  return toolName !== null && CLICK_TOOLS.has(toolName);
}

export function resetCuaPointClickPreflight(sessionId: string): void {
  sessions.delete(sessionId);
  resetCuaNativeAnnotation(sessionId);
}

function owner(context?: MCPToolCallOptions) {
  return {
    sessionId: context?.sessionId || context?.cuaTakeover?.sessionId || `pid:${process.pid}`,
    agentId: context?.cuaTakeover?.agentId?.trim() || 'primary',
    runId: context?.cuaTakeover?.runId,
  };
}

function targetKey({ pid, window_id: windowId }: Call['args'], agentId: string): string | undefined {
  return validId(pid) && validId(windowId) ? JSON.stringify([agentId, pid, windowId]) : undefined;
}

/** Called after app identity and action policy have resolved, before showing the card. */
export async function preflightBeforeCuaApproval(
  toolCallId: string, toolName: string | null, args: Call['args'], context: MCPToolCallOptions,
): Promise<ToolResult | null> {
  if (!isCuaPointClickTool(toolName)) return null;
  const { sessionId, agentId, runId } = owner(context);
  const key = targetKey(args, agentId);
  const frame = key ? sessions.get(sessionId)?.windows.get(key) : undefined;
  if (!runId || frame?.runId !== runId || typeof frame?.observation !== 'object') return null;
  const { getMCPClient } = await import('./mcpClient');
  return getMCPClient().checkCuaPointClickBeforeApproval(toolCallId, toolName, args, context);
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function validId(value: unknown): value is number {
  return finite(value) && Number.isSafeInteger(value) && value > 0;
}

function parseBounds(value: unknown): Bounds | undefined {
  const { x, y, width, height } = object(value) ?? {};
  if (finite(x) && finite(y) && finite(width) && finite(height) && width > 0 && height > 0) {
    return { x, y, width, height };
  }
}

function remember(session: Session, key: string, result: ToolResult, runId?: string): void {
  const frame = object(result.metadata?.mcpStructuredContent);
  const image = object(result.metadata?.cuaScreenshot);
  const bounds = parseBounds(frame?.window_bounds);
  const { screenshot_width: width, screenshot_height: height, screenshot_scale: scale } = frame ?? {};
  const data = image?.data;
  const observation: Observation = typeof data !== 'string' || !data ? 'image_component_missing'
    : !bounds || !validId(width) || !validId(height) || !finite(scale) || scale <= 0 ? 'screenshot_frame_missing'
    : { data, width, height, bounds, scale };
  session.windows.delete(key);
  session.windows.set(key, { observation, runId });
  if (session.windows.size > MAX_WINDOWS_PER_SESSION) {
    const oldest = session.windows.keys().next().value;
    if (oldest !== undefined) session.windows.delete(oldest);
  }
}

/** Crop coordinates are in raw capture pixels, but the model sees the resized PNG. */
function zoomGeometry(shot: Screenshot, target: Point) {
  const rawWidth = Math.round(shot.bounds.width * shot.scale);
  const rawHeight = Math.round(shot.bounds.height * shot.scale);
  // The driver's resize registry uses original width / delivered width for both axes.
  const ratio = rawWidth / shot.width;
  const original = cuaTargetPatch(shot.width, shot.height, target.x, target.y);
  const axis = (start: number, length: number, limit: number) => {
    const lo = Math.min(limit, Math.round(start * ratio));
    const hi = Math.min(limit, Math.round((start + length) * ratio));
    const pad = Math.max(1, hi - lo) * ZOOM_PADDING;
    return { lo, hi, origin: Math.floor(Math.max(0, lo - pad)), end: Math.floor(Math.min(limit, hi + pad)) };
  };
  const x = axis(original.left, original.width, rawWidth);
  const y = axis(original.top, original.height, rawHeight);
  const zoomWidth = x.end - x.origin;
  if (x.hi <= x.lo || y.hi <= y.lo || zoomWidth > ZOOM_MAX_WIDTH) return undefined;
  return {
    args: { x1: x.lo, y1: y.lo, x2: x.hi, y2: y.hi },
    original,
    live: { left: x.lo - x.origin, top: y.lo - y.origin, width: x.hi - x.lo, height: y.hi - y.lo },
  };
}

async function probe(client: Client, name: string, args: Record<string, unknown>, timeout: number, signal?: AbortSignal) {
  const start = performance.now();
  try {
    signal?.throwIfAborted();
    const result = await client.callTool({ name, arguments: args }, { timeout, signal });
    logger.debug(`CUA point-click check: ${name}`, { durationMs: performance.now() - start, success: !result.isError });
    return result.isError ? undefined : result;
  } catch {
    // Neither raw driver errors nor any image data belong in the warning log.
    return undefined;
  }
}

async function check(client: Client, target: Target, shot: Observation | undefined, signal?: AbortSignal): Promise<Check> {
  if (!shot) return { unavailable: 'no_earlier_picture' };
  if (typeof shot === 'string') return { unavailable: shot };

  const list = await probe(client, 'list_windows', { pid: target.pid }, CUA_POINT_CLICK_CHECK.LIST_TIMEOUT_MS, signal);
  const windows = object(list?.structuredContent)?.windows;
  if (!Array.isArray(windows)) return { unavailable: 'window_list_failed' };
  const records = windows.map(object);
  const window = records.find((record) => record?.window_id === target.windowId && record?.pid === target.pid);
  if (!window) {
    return records.every((record) => validId(record?.window_id) && validId(record?.pid))
      ? { changed: 'cua_window_gone' } : { unavailable: 'window_list_failed' };
  }
  const current = parseBounds(window.bounds);
  if (!current) return { unavailable: 'window_list_failed' };
  const previous = shot.bounds;
  if ((['x', 'y', 'width', 'height'] as const).some((key) => Math.abs(current[key] - previous[key]) > BOUNDS_TOLERANCE_PT)) {
    return { changed: 'cua_window_moved_or_resized' };
  }

  if (target.x < 0 || target.y < 0 || target.x >= shot.width || target.y >= shot.height) {
    return { unavailable: 'point_outside_picture' };
  }
  const geometry = zoomGeometry(shot, target);
  if (!geometry) return { unavailable: 'capture_geometry_unavailable' };
  // No pid: unlike a model-issued zoom, this does not replace its zoom context.
  const zoom = await probe(client, 'zoom', { window_id: target.windowId, ...geometry.args }, CUA_POINT_CLICK_CHECK.ZOOM_TIMEOUT_MS, signal);
  if (!zoom || signal?.aborted) return { unavailable: 'capture_failed' };
  const image = zoom.content.find((item) => item.type === 'image');
  if (!image || !('data' in image) || typeof image.data !== 'string' || !image.data) {
    return { unavailable: 'image_component_missing' };
  }
  const comparison = await compareCuaPatches(
    { data: shot.data, rect: geometry.original }, { data: image.data, rect: geometry.live },
  );
  if (comparison.outcome === 'unavailable') return { unavailable: comparison.reason };
  logger.debug('CUA point-click patch compared', { meanDelta: comparison.meanDelta });
  return comparison.outcome === 'same' ? { passed: true } : { changed: 'cua_target_area_changed' };
}

export async function withCuaPointClickPreflight<T extends ToolResult | null>(
  call: Call & { generation?: () => string | undefined }, client: Client, options: MCPToolCallOptions | number,
  send: () => Promise<T>, beforeApproval = false,
): Promise<T | ToolResult> {
  const { toolCallId, serverName, toolName, args, generation } = call;
  const context = typeof options === 'number' ? undefined : options;
  if (serverName !== CUA_DRIVER_SERVER_NAME || context?.cuaStatefulFacade) return send();
  const deliver = !beforeApproval && generation
    ? () => trackCuaNativeAnnotation(toolName, args, context, generation, send) : send;
  const { pid, window_id: windowId, x, y } = args;
  const { sessionId, agentId, runId } = owner(context);
  const signal = context?.abortSignal;
  const key = targetKey(args, agentId);
  if (!beforeApproval && toolName === 'get_window_state' && key) {
    let session = sessions.get(sessionId);
    if (!session) {
      session = { windows: new Map(), refusals: new Map() };
      sessions.set(sessionId, session);
    }
    const result = await deliver();
    if (result?.success && !signal?.aborted && !(args.include_screenshot === false && !args.screenshot_out_file)) {
      remember(session, key, result, runId);
    }
    return result;
  }
  if (!isCuaPointClickTool(toolName) || !finite(x) || !finite(y) || args.element_index != null || args.element_token != null) {
    return deliver();
  }
  const session = sessions.get(sessionId);
  const target = key && validId(pid) && validId(windowId) ? { key, pid, windowId, x, y } : undefined;
  const remembered = target && session?.windows.get(target.key);
  // Before action approval, only inspect a patch from an authorized look in this
  // run, under the same session, agent and target. Never expose probe results.
  if (beforeApproval && (!runId || remembered?.runId !== runId || typeof remembered?.observation !== 'object')) return deliver();
  const start = performance.now();
  const checked: Check = args.from_zoom === true ? { unavailable: 'from_zoom' }
    : args.scope === 'desktop' ? { unavailable: 'desktop_scope' }
    : !target ? { unavailable: validId(windowId) ? 'no_pid' : 'no_window_id' }
    : await check(client, target, remembered?.observation, signal);
  if (signal?.aborted) return buildCancelledToolResult(toolCallId);
  const durationMs = performance.now() - start;
  if ('unavailable' in checked) {
    if (beforeApproval) return deliver();
    logger.warn('CUA point-click preflight could not compare; delivering unchanged', { toolName, reason: checked.unavailable, durationMs });
  } else if ('changed' in checked && session && target) {
    const prior = session.refusals.get(agentId);
    const repeated = prior?.target.key === target.key
      && Math.hypot(prior.target.x - x, prior.target.y - y) <= PATCH_RADIUS_PX ? prior : undefined;
    const count = (repeated?.count ?? 0) + 1;
    session.refusals.set(agentId, { target: repeated?.target ?? target, count });
    const code = checked.changed;
    const next = count > 2
      ? 'Stop using coordinates for this target. Use an element number from a fresh get_window_state, or tell the user it could not be clicked.'
      : 'Call get_window_state again before deciding where to click.';
    logger.info('CUA point-click preflight refused delivery', { toolName, code, durationMs });
    const result = refusedCuaCall({ toolCallId, serverName, toolName, error: `${code}: ${CHANGE_MESSAGES[code]} ${next}`, code });
    return { ...result, metadata: { ...result.metadata, cuaPointClickRefusal: code } };
  } else if ('passed' in checked && !beforeApproval) {
    session?.refusals.delete(agentId);
    logger.debug('CUA point-click preflight passed', { toolName, durationMs });
  }
  return deliver();
}
