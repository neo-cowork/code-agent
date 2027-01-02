// ============================================================================
// Surface Execution Domain IPC Helper — Real-Time Co-Drive Actions (ADR-092)
// ============================================================================

import type { IPCRequest, IPCResponse } from '../../shared/ipc';
import {
  REALTIME_CODRIVE_DEFAULTS,
  type RealtimeCodriveConfigRequestV1,
  type RealtimeCodriveMode,
  type RealtimeCodriveScopeRequestV1,
  type RealtimeCodriveSnapshotResultV1,
  type RealtimeCodriveSpeedTier,
  type RealtimeCodriveStartRequestV1,
  type RealtimeCodriveSteerRequestV1,
  type RealtimeCodriveSteerSource,
  type RealtimeCodriveYieldReason,
  type RealtimeCodriveYieldRequestV1,
} from '../../shared/contract/realtimeCodrive';
import {
  getRealtimeCodriveSessionService,
  RealtimeCodriveError,
  type RealtimeCodriveSessionService,
} from '../services/surfaceExecution/RealtimeCodriveSessionService';

type RealtimeCodriveApi = Pick<
  RealtimeCodriveSessionService,
  'getState' | 'start' | 'steer' | 'yieldToHuman' | 'pause' | 'resume' | 'stop' | 'updateConfig'
>;

const MODES = new Set<string>(['operate', 'tutor']);
const SPEED_TIERS = new Set<string>(['careful', 'balanced', 'fast']);
const STEER_SOURCES = new Set<string>(['voice', 'text']);
const YIELD_REASONS = new Set<string>(['pointer_moved', 'double_escape', 'user_click']);

const SCOPE_KEYS = new Set(['version', 'conversationId', 'surfaceSessionId']);
const START_KEYS = new Set([
  'version',
  'conversationId',
  'surfaceSessionId',
  'goal',
  'mode',
  'speedTier',
]);
const STEER_KEYS = new Set([
  'version',
  'conversationId',
  'surfaceSessionId',
  'utterance',
  'source',
]);
const YIELD_KEYS = new Set([
  'version',
  'conversationId',
  'surfaceSessionId',
  'reason',
]);
const CONFIG_KEYS = new Set([
  'version',
  'conversationId',
  'surfaceSessionId',
  'mode',
  'speedTier',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function nonEmptyString(value: unknown, maxLength = 256): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

function invalid(message: string): IPCResponse<RealtimeCodriveSnapshotResultV1> {
  return {
    success: false,
    error: { code: 'INVALID_ARGS', message },
  };
}

function parseScope(value: unknown): RealtimeCodriveScopeRequestV1 | null {
  if (
    !isRecord(value)
    || !hasOnlyKeys(value, SCOPE_KEYS)
    || value.version !== 1
    || !nonEmptyString(value.conversationId)
    || !nonEmptyString(value.surfaceSessionId)
  ) {
    return null;
  }
  return {
    version: 1,
    conversationId: value.conversationId.trim(),
    surfaceSessionId: value.surfaceSessionId.trim(),
  };
}

function parseStart(value: unknown): RealtimeCodriveStartRequestV1 | null {
  if (
    !isRecord(value)
    || !hasOnlyKeys(value, START_KEYS)
    || value.version !== 1
    || !nonEmptyString(value.conversationId)
    || !nonEmptyString(value.surfaceSessionId)
  ) {
    return null;
  }
  if (value.goal !== undefined && (typeof value.goal !== 'string' || value.goal.length > REALTIME_CODRIVE_DEFAULTS.MAX_UTTERANCE_CHARS)) {
    return null;
  }
  if (value.mode !== undefined && (typeof value.mode !== 'string' || !MODES.has(value.mode))) {
    return null;
  }
  if (value.speedTier !== undefined && (typeof value.speedTier !== 'string' || !SPEED_TIERS.has(value.speedTier))) {
    return null;
  }
  return {
    version: 1,
    conversationId: value.conversationId.trim(),
    surfaceSessionId: value.surfaceSessionId.trim(),
    ...(typeof value.goal === 'string' ? { goal: value.goal } : {}),
    ...(typeof value.mode === 'string' ? { mode: value.mode as RealtimeCodriveMode } : {}),
    ...(typeof value.speedTier === 'string' ? { speedTier: value.speedTier as RealtimeCodriveSpeedTier } : {}),
  };
}

function parseSteer(value: unknown): RealtimeCodriveSteerRequestV1 | null {
  if (
    !isRecord(value)
    || !hasOnlyKeys(value, STEER_KEYS)
    || value.version !== 1
    || !nonEmptyString(value.conversationId)
    || !nonEmptyString(value.surfaceSessionId)
    || !nonEmptyString(value.utterance, REALTIME_CODRIVE_DEFAULTS.MAX_UTTERANCE_CHARS)
    || typeof value.source !== 'string'
    || !STEER_SOURCES.has(value.source)
  ) {
    return null;
  }
  return {
    version: 1,
    conversationId: value.conversationId.trim(),
    surfaceSessionId: value.surfaceSessionId.trim(),
    utterance: value.utterance.trim(),
    source: value.source as RealtimeCodriveSteerSource,
  };
}

function parseYield(value: unknown): RealtimeCodriveYieldRequestV1 | null {
  if (
    !isRecord(value)
    || !hasOnlyKeys(value, YIELD_KEYS)
    || value.version !== 1
    || !nonEmptyString(value.conversationId)
    || !nonEmptyString(value.surfaceSessionId)
    || typeof value.reason !== 'string'
    || !YIELD_REASONS.has(value.reason)
  ) {
    return null;
  }
  return {
    version: 1,
    conversationId: value.conversationId.trim(),
    surfaceSessionId: value.surfaceSessionId.trim(),
    reason: value.reason as RealtimeCodriveYieldReason,
  };
}

function parseConfig(value: unknown): RealtimeCodriveConfigRequestV1 | null {
  if (
    !isRecord(value)
    || !hasOnlyKeys(value, CONFIG_KEYS)
    || value.version !== 1
    || !nonEmptyString(value.conversationId)
    || !nonEmptyString(value.surfaceSessionId)
  ) {
    return null;
  }
  if (value.mode === undefined && value.speedTier === undefined) {
    return null;
  }
  if (value.mode !== undefined && (typeof value.mode !== 'string' || !MODES.has(value.mode))) {
    return null;
  }
  if (value.speedTier !== undefined && (typeof value.speedTier !== 'string' || !SPEED_TIERS.has(value.speedTier))) {
    return null;
  }
  return {
    version: 1,
    conversationId: value.conversationId.trim(),
    surfaceSessionId: value.surfaceSessionId.trim(),
    ...(typeof value.mode === 'string' ? { mode: value.mode as RealtimeCodriveMode } : {}),
    ...(typeof value.speedTier === 'string' ? { speedTier: value.speedTier as RealtimeCodriveSpeedTier } : {}),
  };
}

export function handleRealtimeCodriveIpcAction(
  request: IPCRequest,
  getCodrive: () => RealtimeCodriveApi = getRealtimeCodriveSessionService,
): IPCResponse<RealtimeCodriveSnapshotResultV1> {
  try {
    const service = getCodrive();
    if (request.action === 'codriveGetState') {
      const payload = parseScope(request.payload);
      if (!payload) return invalid('Expected scoped conversation and Surface session.');
      return { success: true, data: { version: 1, snapshot: service.getState(payload) } };
    }
    if (request.action === 'codriveStart') {
      const payload = parseStart(request.payload);
      if (!payload) return invalid('Expected valid co-drive start payload.');
      return { success: true, data: { version: 1, snapshot: service.start(payload) } };
    }
    if (request.action === 'codriveSteer') {
      const payload = parseSteer(request.payload);
      if (!payload) return invalid('Expected scoped steering utterance and source.');
      return {
        success: true,
        data: {
          version: 1,
          snapshot: service.steer(payload, payload.utterance, payload.source),
        },
      };
    }
    if (request.action === 'codriveYieldToHuman') {
      const payload = parseYield(request.payload);
      if (!payload) return invalid('Expected scoped yield reason.');
      return {
        success: true,
        data: { version: 1, snapshot: service.yieldToHuman(payload, payload.reason).snapshot },
      };
    }
    if (request.action === 'codrivePause') {
      const payload = parseScope(request.payload);
      if (!payload) return invalid('Expected scoped conversation and Surface session.');
      return { success: true, data: { version: 1, snapshot: service.pause(payload) } };
    }
    if (request.action === 'codriveResume') {
      const payload = parseScope(request.payload);
      if (!payload) return invalid('Expected scoped conversation and Surface session.');
      return { success: true, data: { version: 1, snapshot: service.resume(payload) } };
    }
    if (request.action === 'codriveStop') {
      const payload = parseScope(request.payload);
      if (!payload) return invalid('Expected scoped conversation and Surface session.');
      return { success: true, data: { version: 1, snapshot: service.stop(payload) } };
    }
    if (request.action === 'codriveUpdateConfig') {
      const payload = parseConfig(request.payload);
      if (!payload) return invalid('Expected scoped co-drive mode or speedTier.');
      return {
        success: true,
        data: {
          version: 1,
          snapshot: service.updateConfig(payload, {
            mode: payload.mode,
            speedTier: payload.speedTier,
          }),
        },
      };
    }
    return invalid('Unsupported co-drive action.');
  } catch (error) {
    if (error instanceof RealtimeCodriveError) {
      return {
        success: false,
        error: { code: error.code, message: error.message },
      };
    }
    return {
      success: false,
      error: { code: 'CODRIVE_ACTION_FAILED', message: 'Co-drive request failed safely.' },
    };
  }
}
