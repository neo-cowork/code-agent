// ============================================================================
// CUA Root Parsing & Off-Space Background Action Policy
// ============================================================================
// Cohesive helper module extracted from cuaStateAdapter.ts so root parsing and
// off-Space/occluded background AX safety fences stay concise and auditable.
// ============================================================================

import type {
  ComputerUseMutationV1,
  ComputerUseRootRefV1,
} from '../../shared/contract/desktop';

export interface RootBackingMeta {
  minimized?: boolean;
  kind?: string;
}

export interface CuaStateAdapterOptions {
  /**
   * Allow background AX element-backed actions on occluded or off-Space windows
   * when the driver reports valid window and AX backing. Screen annotations,
   * foreground delivery, coordinate/point mutations, drag, minimized windows,
   * and degraded observations remain strictly rejected.
   */
  allowOffSpaceBackground?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function usableAnnotationFrame(
  frame: { x: number; y: number; width: number; height: number } | null | undefined,
): { x: number; y: number; width: number; height: number } | undefined {
  if (!frame) return undefined;
  const { x, y, width, height } = frame;
  if (![x, y, width, height].every((value) => Number.isFinite(value))) return undefined;
  if (width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

export function parseRoot(value: unknown): ComputerUseRootRefV1 | null {
  if (!isRecord(value)) return null;
  const pid = integer(value.pid);
  const windowId = integer(value.window_id ?? value.windowId);
  if (pid === undefined || windowId === undefined) return null;
  const rawBounds = isRecord(value.bounds) ? value.bounds : undefined;
  const x = finiteNumber(rawBounds?.x);
  const y = finiteNumber(rawBounds?.y);
  const width = finiteNumber(rawBounds?.width);
  const height = finiteNumber(rawBounds?.height);
  const bounds = x !== undefined && y !== undefined && width !== undefined && height !== undefined
    ? { x, y, width, height }
    : undefined;
  return {
    provider: 'cua-driver',
    pid,
    windowId,
    ...(typeof value.app_name === 'string' ? { appName: value.app_name } : {}),
    ...(typeof value.title === 'string' ? { title: value.title } : {}),
    ...(bounds ? { bounds } : {}),
    ...(typeof value.is_on_screen === 'boolean' ? { isOnScreen: value.is_on_screen } : {}),
    ...(typeof value.on_current_space === 'boolean'
      ? { onCurrentSpace: value.on_current_space }
      : {}),
  };
}

export function parseRootMeta(value: unknown): RootBackingMeta | null {
  if (!isRecord(value)) return null;
  const minimized = typeof value.minimized === 'boolean' ? value.minimized : undefined;
  const kind = nonEmptyString(value.kind);
  if (minimized === undefined && !kind) return null;
  return {
    ...(minimized !== undefined ? { minimized } : {}),
    ...(kind ? { kind } : {}),
  };
}

/**
 * Determines whether an occluded or off-Space window can safely receive a
 * background AX action without touching the user's active Space or foreground.
 * All stale-ref, TTL, generation, revision, and app-identity fences have
 * already been verified before reaching this check.
 */
export function canActOnOffSpaceRoot(params: {
  degraded?: boolean;
  elementCount: number;
  hasElementRef: (ref: string) => boolean;
  providerSnapshotId: string;
  current: ComputerUseRootRefV1;
  meta: RootBackingMeta | undefined;
  mutation: ComputerUseMutationV1 | undefined;
  requestAllowOffSpace: boolean | undefined;
  adapterAllowOffSpace: boolean | undefined;
}): boolean {
  const enabled = params.requestAllowOffSpace ?? params.adapterAllowOffSpace ?? false;
  const { mutation } = params;
  if (!enabled || !mutation) return false;
  // Never deliver foreground input, coordinate clicks, or drags to a non-visible window.
  if (mutation.deliveryMode === 'foreground' || mutation.point || mutation.kind === 'drag') {
    return false;
  }
  // Require an AX element-backed target present in the verified observation state.
  if (!mutation.elementRef || !params.hasElementRef(mutation.elementRef)) return false;
  if (params.degraded === true || params.elementCount === 0 || !params.providerSnapshotId) {
    return false;
  }
  // Reject minimized windows and non-actionable helper/indicator windows.
  if (params.meta?.minimized === true) return false;
  if (params.meta?.kind === 'window_sharing_indicator' || params.meta?.kind === 'passive_popup') {
    return false;
  }
  // Reject degenerate window bounds if the driver explicitly reported them.
  if (params.current.bounds && !usableAnnotationFrame(params.current.bounds)) return false;
  return true;
}
