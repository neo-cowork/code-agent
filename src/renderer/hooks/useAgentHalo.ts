import { useEffect, useRef } from 'react';
import ipcService from '../services/ipcService';
import { IPC_CHANNELS } from '@shared/ipc';
import {
  invokeNativeCommandAction,
  type AgentHaloModePayload,
  type AgentHaloTargetRect,
} from '../services/nativeCommandFacade';
import type { AgentPointerEvent, AgentPointerNativeCursorCapability } from '@shared/contract';
import { parseAgentPointerNativeCursorCapability } from '@shared/utils/agentPointer';
import { formatSurfaceExecutionCopy, getSurfaceExecutionTranslations } from '../i18n/surfaceExecution';
import { isAgentPointerEvent } from '../stores/agentPointerStore';
import { useAppStore } from '../stores/appStore';
import { useTakeoverStopStore } from '../stores/takeoverStopStore';
import { isTerminalAgentError } from './agent/effects/useSessionLifecycleEffects';

function extractAgentPointerEvent(data: unknown): AgentPointerEvent | undefined {
  const meta = (
    data as
      | { metadata?: { agentPointerEvent?: unknown; browserComputerProof?: { agentPointerEvent?: unknown } } }
      | undefined
  )?.metadata;
  if (isAgentPointerEvent(meta?.agentPointerEvent)) {
    return meta.agentPointerEvent;
  }
  if (isAgentPointerEvent(meta?.browserComputerProof?.agentPointerEvent)) {
    return meta.browserComputerProof.agentPointerEvent;
  }
  return undefined;
}

export const RUN_END_EVENTS = new Set<string>(['agent_complete', 'agent_cancelled', 'stream_end', 'error']);
/** agent 动作后光晕保持亮实的时长，之后降为 idle（暗虚，用户驱动或空闲） */
const ACTIVE_HOLD_MS = 2200;

const CUA_TOOL_PREFIX = 'mcp__cua-driver__';

/** 只读观察 / 元数据工具：不触发前台接管边框。 */
const CUA_PASSIVE_TOOLS = new Set<string>([
  'start_session',
  'list_apps',
  'list_windows',
  'get_window_state',
  'get_desktop_state',
  'get_accessibility_tree',
  'screenshot',
  'zoom',
  'check_permissions',
  'get_screen_size',
  'get_cursor_position',
  'get_config',
  'set_config',
  'set_agent_cursor_enabled',
  'set_agent_cursor_motion',
  'set_agent_cursor_theme',
  'get_agent_cursor_state',
  'get_recording_state',
  'health_report',
  'check_for_update',
]);

/** 始终操控真实前台指针或切换窗口焦点的 cua-driver 工具。 */
const CUA_ALWAYS_FOREGROUND_TOOLS = new Set<string>([
  'drag',
  'move_cursor',
  'mouse_down',
  'mouse_up',
  'activate_app',
  'focus_window',
  'bring_to_front',
]);

/** 传 element_index 时默认走后台 AX，否则按坐标/全局输入走前台。 */
const CUA_AX_BACKGROUND_CAPABLE_TOOLS = new Set<string>([
  'click',
  'double_click',
  'right_click',
  'middle_click',
  'triple_click',
  'scroll',
  'type_text',
  'press_key',
  'hotkey',
  'key_down',
  'key_up',
]);

type CuaToolStartClassification =
  | { kind: 'ignore' }
  | { kind: 'end_session' }
  | { kind: 'background'; toolCallId: string | null }
  | {
      kind: 'foreground';
      toolCallId: string | null;
      appName?: string;
      targetRect?: AgentHaloTargetRect;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseTargetRect(candidate: unknown): AgentHaloTargetRect | undefined {
  if (!isRecord(candidate)) return undefined;
  const { x, y, width, height } = candidate;
  if (
    typeof x !== 'number'
    || typeof y !== 'number'
    || typeof width !== 'number'
    || typeof height !== 'number'
  ) {
    return undefined;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return undefined;
  }
  if (width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

function extractTargetRect(args: Record<string, unknown> | undefined): AgentHaloTargetRect | undefined {
  if (!args) return undefined;
  return (
    parseTargetRect(args.window_bounds)
    ?? parseTargetRect(args.target_rect)
    ?? parseTargetRect(args.targetRect)
  );
}

function extractHostAppName(data: Record<string, unknown>): string | undefined {
  const targetContext = isRecord(data.targetContext) ? data.targetContext : undefined;
  if (targetContext?.kind === 'app' && typeof targetContext.label === 'string') {
    const trimmed = targetContext.label.trim();
    if (trimmed) return trimmed;
  }
  const disclosure = isRecord(data.guiTakeoverDisclosure) ? data.guiTakeoverDisclosure : undefined;
  if (typeof disclosure?.appName === 'string') {
    const trimmed = disclosure.appName.trim();
    if (trimmed) return trimmed;
  }
  return undefined;
}

function classifyCuaToolCallStart(data: unknown): CuaToolStartClassification {
  if (!isRecord(data) || typeof data.name !== 'string' || !data.name.startsWith(CUA_TOOL_PREFIX)) {
    return { kind: 'ignore' };
  }
  const toolName = data.name.slice(CUA_TOOL_PREFIX.length);
  if (!toolName) return { kind: 'ignore' };
  if (toolName === 'end_session') return { kind: 'end_session' };
  if (CUA_PASSIVE_TOOLS.has(toolName)) return { kind: 'ignore' };

  const toolCallId = typeof data.id === 'string' && data.id.trim() ? data.id : null;
  const args = isRecord(data.arguments) ? data.arguments : undefined;
  const deliveryMode = typeof args?.delivery_mode === 'string'
    ? args.delivery_mode
    : (typeof args?.deliveryMode === 'string' ? args.deliveryMode : undefined);

  if (deliveryMode === 'background') {
    return { kind: 'background', toolCallId };
  }

  let isForeground: boolean;
  if (deliveryMode === 'foreground' || CUA_ALWAYS_FOREGROUND_TOOLS.has(toolName)) {
    isForeground = true;
  } else if (toolName === 'launch_app') {
    isForeground = args?.background === false || args?.activate === true;
  } else if (toolName === 'set_value') {
    isForeground = false;
  } else if (CUA_AX_BACKGROUND_CAPABLE_TOOLS.has(toolName)) {
    const hasElementIndex = args?.element_index !== undefined || args?.elementIndex !== undefined;
    isForeground = !hasElementIndex;
  } else {
    const hasElementIndex = args?.element_index !== undefined || args?.elementIndex !== undefined;
    isForeground = !hasElementIndex;
  }

  if (!isForeground) {
    return { kind: 'background', toolCallId };
  }

  const appName = extractHostAppName(data);
  const targetRect = extractTargetRect(args);
  return {
    kind: 'foreground',
    toolCallId,
    ...(appName ? { appName } : {}),
    ...(targetRect ? { targetRect } : {}),
  };
}

function buildForegroundStatusLabel(appName?: string): string {
  const copy = getSurfaceExecutionTranslations(useAppStore.getState().language).foregroundOverlay;
  return appName
    ? formatSurfaceExecutionCopy(copy.operatingApp, { app: appName })
    : copy.operatingDesktop;
}

function isForegroundHaloMode(mode: AgentHaloModePayload['mode']): boolean {
  return mode === 'active' || mode === 'foreground' || mode === 'takeover';
}

/**
 * Agent Halo — CUA 原生驱动真实指针时，全屏透明 overlay 光晕 + 前台屏幕发光边框与顶部状态胶囊
 * （单指针共驾聚光灯 + 前台接管视觉边界）。
 *
 * - 提前激活：前台 `mcp__cua-driver__*` 在 `tool_call_start` 即拉起发光边框与本地化状态胶囊；
 *   后台 AX 调用不显示边框，并在切回后台时自动收起边框保持无打扰。
 * - 兼容路径：既有 `tool_call_end` 原生指针能力确认（`active` / `idle`）保持完整兼容。
 * - 隐藏：owner 的 `end_session`、紧急停止、`cua_takeover` 结束或 run 终态；warning error 不算终态。
 * - Tauri 不可用（web 模式）→ 全程静默 no-op。
 *
 * 在 App 顶层挂载一次。
 */
export function useAgentHalo(): void {
  const lifecycleRef = useRef<{
    ownerSessionId: string | null;
    phase: 'hidden' | 'showing' | 'shown';
    generation: number;
    pendingPayload: AgentHaloModePayload;
    inFlightForegroundCallIds: Set<string>;
    inFlightBackgroundCallIds: Set<string>;
  }>({
    ownerSessionId: null,
    phase: 'hidden',
    generation: 0,
    pendingPayload: { mode: 'active' },
    inFlightForegroundCallIds: new Set(),
    inFlightBackgroundCallIds: new Set(),
  });
  const idleTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let disposed = false;

    const clearIdleTimer = () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };

    const hide = (sessionId: string | null, force = false) => {
      const lifecycle = lifecycleRef.current;
      if (!force && (!sessionId || lifecycle.ownerSessionId !== sessionId)) return;
      clearIdleTimer();
      lifecycle.inFlightForegroundCallIds.clear();
      lifecycle.inFlightBackgroundCallIds.clear();
      lifecycle.pendingPayload = { mode: 'active' };
      if (lifecycle.phase === 'hidden') return;
      lifecycle.generation += 1;
      lifecycle.ownerSessionId = null;
      lifecycle.phase = 'hidden';
      void invokeNativeCommandAction('hideAgentHalo').catch(() => {});
    };

    const scheduleIdle = (sessionId: string, generation: number) => {
      if (disposed) return;
      const lifecycle = lifecycleRef.current;
      if (
        lifecycle.phase !== 'shown'
        || lifecycle.ownerSessionId !== sessionId
        || lifecycle.generation !== generation
        || lifecycle.inFlightForegroundCallIds.size > 0
      ) {
        return;
      }
      clearIdleTimer();
      idleTimerRef.current = window.setTimeout(() => {
        idleTimerRef.current = null;
        const current = lifecycleRef.current;
        if (
          !disposed
          && current.phase === 'shown'
          && current.ownerSessionId === sessionId
          && current.generation === generation
          && current.inFlightForegroundCallIds.size === 0
        ) {
          void invokeNativeCommandAction('setAgentHaloMode', { mode: 'idle' }).catch(() => {});
        }
      }, ACTIVE_HOLD_MS);
    };

    const applyMode = async (
      sessionId: string,
      generation: number,
      payload: AgentHaloModePayload,
      scheduleIdleAfter: boolean,
    ) => {
      clearIdleTimer();
      try {
        await invokeNativeCommandAction('setAgentHaloMode', payload);
        if (scheduleIdleAfter && isForegroundHaloMode(payload.mode)) {
          scheduleIdle(sessionId, generation);
        }
      } catch {
        // Tauri 不可用 → 忽略，不影响主流程
      }
    };

    const claimAndShow = async (sessionId: string, initialPayload: AgentHaloModePayload) => {
      const lifecycle = lifecycleRef.current;
      lifecycle.ownerSessionId = sessionId;
      lifecycle.phase = 'showing';
      lifecycle.pendingPayload = initialPayload;
      const generation = ++lifecycle.generation;

      try {
        await invokeNativeCommandAction('showAgentHalo');
      } catch {
        const current = lifecycleRef.current;
        if (
          current.phase === 'showing'
          && current.ownerSessionId === sessionId
          && current.generation === generation
        ) {
          current.generation += 1;
          current.ownerSessionId = null;
          current.phase = 'hidden';
          current.inFlightForegroundCallIds.clear();
          current.inFlightBackgroundCallIds.clear();
          current.pendingPayload = { mode: 'active' };
          clearIdleTimer();
        }
        return;
      }

      const current = lifecycleRef.current;
      if (
        disposed
        || current.phase !== 'showing'
        || current.ownerSessionId !== sessionId
        || current.generation !== generation
      ) {
        if (disposed || current.phase === 'hidden') {
          void invokeNativeCommandAction('hideAgentHalo').catch(() => {});
        }
        return;
      }

      current.phase = 'shown';
      await applyMode(
        sessionId,
        generation,
        current.pendingPayload,
        current.inFlightForegroundCallIds.size === 0,
      );
    };

    const markActive = (
      sessionId: string,
      capability: AgentPointerNativeCursorCapability,
    ) => {
      const lifecycle = lifecycleRef.current;
      if (lifecycle.phase === 'hidden') {
        if (
          capability.enabled !== true
          || capability.status !== 'native'
          || capability.provider !== 'cua-driver'
          || capability.supportsSystemOverlay !== true
        ) {
          return;
        }
        void claimAndShow(sessionId, { mode: 'active' });
        return;
      }
      if (lifecycle.ownerSessionId !== sessionId || lifecycle.phase === 'showing') return;
      if (capability.status !== 'native' && capability.status !== 'fallback') return;

      const generation = ++lifecycle.generation;
      void applyMode(sessionId, generation, { mode: 'active' }, true);
    };

    const handleToolCallStart = (sessionId: string | null, data: unknown) => {
      if (!sessionId) return;
      const classification = classifyCuaToolCallStart(data);
      if (classification.kind === 'ignore') return;
      if (classification.kind === 'end_session') {
        hide(sessionId);
        return;
      }

      const lifecycle = lifecycleRef.current;
      if (classification.kind === 'background') {
        if (lifecycle.ownerSessionId === sessionId && lifecycle.phase !== 'hidden') {
          if (classification.toolCallId) {
            lifecycle.inFlightBackgroundCallIds.add(classification.toolCallId);
          }
          if (lifecycle.inFlightForegroundCallIds.size === 0) {
            const bgPayload: AgentHaloModePayload = { mode: 'background' };
            lifecycle.pendingPayload = bgPayload;
            if (lifecycle.phase === 'shown') {
              const generation = ++lifecycle.generation;
              void applyMode(sessionId, generation, bgPayload, false);
            }
          }
        }
        return;
      }

      const payload: AgentHaloModePayload = {
        mode: 'foreground',
        statusLabel: buildForegroundStatusLabel(classification.appName),
        ...(classification.appName ? { appName: classification.appName } : {}),
        ...(classification.targetRect ? { targetRect: classification.targetRect } : {}),
      };

      if (lifecycle.phase === 'hidden') {
        if (classification.toolCallId) {
          lifecycle.inFlightForegroundCallIds.add(classification.toolCallId);
        }
        void claimAndShow(sessionId, payload);
        return;
      }

      if (lifecycle.ownerSessionId !== sessionId) return;
      if (classification.toolCallId) {
        lifecycle.inFlightForegroundCallIds.add(classification.toolCallId);
      }
      lifecycle.pendingPayload = payload;
      if (lifecycle.phase === 'showing') return;

      const generation = ++lifecycle.generation;
      void applyMode(
        sessionId,
        generation,
        payload,
        lifecycle.inFlightForegroundCallIds.size === 0,
      );
    };

    const unsubscribe = ipcService.on(IPC_CHANNELS.AGENT_EVENT, (event) => {
      if (disposed) return;
      const sessionId = typeof event.sessionId === 'string' && event.sessionId.trim()
        ? event.sessionId
        : null;

      if (event.type === 'tool_call_start') {
        handleToolCallStart(sessionId, event.data);
        return;
      }

      if (event.type === 'tool_call_end') {
        const data = event.data as { toolCallId?: unknown; metadata?: Record<string, unknown> };
        const metadata = data.metadata;
        const toolCallId = typeof data.toolCallId === 'string' && data.toolCallId.trim()
          ? data.toolCallId
          : null;
        const lifecycle = lifecycleRef.current;

        if (sessionId && lifecycle.ownerSessionId === sessionId && metadata?.toolName === 'end_session') {
          hide(sessionId);
          return;
        }

        if (toolCallId && lifecycle.inFlightBackgroundCallIds.delete(toolCallId)) {
          return;
        }

        if (
          sessionId
          && lifecycle.ownerSessionId === sessionId
          && toolCallId
          && lifecycle.inFlightForegroundCallIds.delete(toolCallId)
        ) {
          if (lifecycle.phase === 'shown' && lifecycle.inFlightForegroundCallIds.size === 0) {
            scheduleIdle(sessionId, lifecycle.generation);
          }
          return;
        }

        const pointer = extractAgentPointerEvent(event.data);
        const directCapability = parseAgentPointerNativeCursorCapability(
          metadata?.agentPointerNativeCursor,
        );
        const legacyCapability = pointer?.surface === 'computer'
          ? parseAgentPointerNativeCursorCapability(pointer.nativeCursor)
          : null;
        const capability = directCapability || legacyCapability;
        const isCuaDriver = metadata?.serverName === 'cua-driver'
          || legacyCapability?.provider === 'cua-driver';

        if (!sessionId || !isCuaDriver) return;
        if (metadata?.toolName === 'end_session') {
          hide(sessionId);
          return;
        }
        if (capability) markActive(sessionId, capability);
        return;
      }

      if (event.type === 'cua_takeover') {
        const data = isRecord(event.data) ? event.data : undefined;
        if (data?.phase === 'end' && typeof data.ownerSessionId === 'string') {
          hide(data.ownerSessionId);
        }
        return;
      }

      if (
        RUN_END_EVENTS.has(event.type)
        && (event.type !== 'error' || isTerminalAgentError(event.data))
      ) {
        hide(sessionId);
      }
    });

    const offTakeoverStop = useTakeoverStopStore.subscribe((state, previous) => {
      if (disposed) return;
      if (state.stoppedSessionId && state.stoppedSessionId !== previous.stoppedSessionId) {
        hide(state.stoppedSessionId);
      }
    });

    return () => {
      disposed = true;
      unsubscribe?.();
      offTakeoverStop();
      hide(lifecycleRef.current.ownerSessionId, true);
    };
  }, []);
}
