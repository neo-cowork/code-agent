// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostReasonCode, type AgentEvent } from '../../../src/shared/contract';
import { AgentRunEventCollector } from '../../../src/web/routes/agentRunEventCollector';
import { useAssistantFeedbackEvents } from '../../../src/renderer/components/features/chat/useAssistantFeedbackEvents';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const listeners = vi.hoisted(() => new Map<string, (event: unknown) => void>());

vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: {
    on(channel: string, callback: (event: unknown) => void) {
      listeners.set(channel, callback);
      return () => listeners.delete(channel);
    },
  },
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: { getState: () => ({ currentSessionId: 's1' }) },
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: 'zh' } }) }),
}));

describe('useAssistantFeedbackEvents tool_failure_streak denial binding (M4)', () => {
  const warningText = '「生成图片」连续 2 次没有成功。可以让我重试，或换个说法再试。';

  beforeEach(() => {
    listeners.clear();
    useToastStore.setState({ toasts: [] });
    useAppStore.setState({ resolvedPermissionRequests: {} });
  });

  afterEach(() => {
    useToastStore.setState({ toasts: [] });
    useAppStore.setState({ resolvedPermissionRequests: {} });
  });

  const emitEvent = (event: Record<string, unknown>) => {
    listeners.get('agent:event')?.(event);
  };

  it('still shows new real failure warnings even if the same tool had an earlier deny or never decision in session history', () => {
    useAppStore.setState({
      resolvedPermissionRequests: {
        s1: [
          {
            id: 'perm-old-1',
            tool: 'image_generate',
            type: 'command',
            details: {},
            timestamp: 1_700_000_000_000,
            resolved: true,
            decision: 'deny',
          },
          {
            id: 'perm-old-2',
            tool: 'Bash',
            type: 'command',
            details: {},
            timestamp: 1_700_000_000_001,
            resolved: true,
            decision: 'never',
          },
        ],
      },
    });

    const { unmount } = renderHook(() => useAssistantFeedbackEvents(vi.fn()));

    emitEvent({ type: 'tool_call_start', sessionId: 's1', data: { id: 'tc-real-1', name: 'image_generate' } });
    emitEvent({
      type: 'tool_call_end',
      sessionId: 's1',
      data: { toolCallId: 'tc-real-1', success: false, error: 'HTTP 502 upstream error' },
    });
    emitEvent({ type: 'tool_call_start', sessionId: 's1', data: { id: 'tc-real-2', name: 'image_generate' } });
    emitEvent({
      type: 'tool_call_end',
      sessionId: 's1',
      data: { toolCallId: 'tc-real-2', success: false, error: 'HTTP 502 upstream error' },
    });
    emitEvent({
      type: 'tool_warning',
      sessionId: 's1',
      data: {
        sessionId: 's1',
        code: 'tool_failure_streak',
        toolName: 'image_generate',
        count: 2,
        message: warningText,
      },
    });

    expect(useToastStore.getState().toasts).toMatchObject([{ type: 'warning', message: warningText }]);
    unmount();
  });

  it('suppresses tool_failure_streak when current-run tool_call_end reports user permission denial, and resumes alerting on later real errors', () => {
    const { unmount } = renderHook(() => useAssistantFeedbackEvents(vi.fn()));

    emitEvent({ type: 'tool_call_start', sessionId: 's1', data: { id: 'tc-deny-1', name: 'image_generate' } });
    emitEvent({
      type: 'tool_call_end',
      sessionId: 's1',
      data: {
        toolCallId: 'tc-deny-1',
        success: false,
        metadata: {
          denialSource: 'user',
          hostReason: { code: HostReasonCode.PermissionDeniedByUser, modelText: 'denied' },
        },
      },
    });
    emitEvent({
      type: 'tool_warning',
      sessionId: 's1',
      data: {
        sessionId: 's1',
        code: 'tool_failure_streak',
        toolName: 'image_generate',
        count: 2,
        message: warningText,
      },
    });
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // Subsequent call in the same run fails with a real non-denied error -> warning MUST appear
    emitEvent({ type: 'tool_call_start', sessionId: 's1', data: { id: 'tc-err-2', name: 'image_generate' } });
    emitEvent({
      type: 'tool_call_end',
      sessionId: 's1',
      data: { toolCallId: 'tc-err-2', success: false, error: 'network timeout' },
    });
    emitEvent({
      type: 'tool_warning',
      sessionId: 's1',
      data: {
        sessionId: 's1',
        code: 'tool_failure_streak',
        toolName: 'image_generate',
        count: 2,
        message: warningText,
      },
    });
    expect(useToastStore.getState().toasts).toMatchObject([{ type: 'warning', message: warningText }]);
    unmount();
  });

  it('suppresses only when explicitly bound to USER_DENIED reason or matching denied requestId', () => {
    useAppStore.setState({
      resolvedPermissionRequests: {
        s1: [
          {
            id: 'req-denied',
            tool: 'image_generate',
            type: 'command',
            details: {},
            timestamp: 1_700_000_000_000,
            resolved: true,
            decision: 'deny',
          },
          {
            id: 'req-allowed',
            tool: 'image_generate',
            type: 'command',
            details: {},
            timestamp: 1_700_000_000_001,
            resolved: true,
            decision: 'once',
          },
        ],
      },
    });

    const { unmount } = renderHook(() => useAssistantFeedbackEvents(vi.fn()));

    emitEvent({
      type: 'tool_warning',
      sessionId: 's1',
      data: {
        sessionId: 's1',
        code: 'tool_failure_streak',
        toolName: 'image_generate',
        count: 2,
        message: warningText,
        reason: 'USER_DENIED',
      },
    });
    expect(useToastStore.getState().toasts).toHaveLength(0);

    emitEvent({
      type: 'tool_warning',
      sessionId: 's1',
      data: {
        sessionId: 's1',
        code: 'tool_failure_streak',
        toolName: 'image_generate',
        count: 2,
        message: warningText,
        requestId: 'req-denied',
      },
    });
    expect(useToastStore.getState().toasts).toHaveLength(0);

    emitEvent({
      type: 'tool_warning',
      sessionId: 's1',
      data: {
        sessionId: 's1',
        code: 'tool_failure_streak',
        toolName: 'image_generate',
        count: 2,
        message: warningText,
        requestId: 'req-allowed',
      },
    });
    expect(useToastStore.getState().toasts).toMatchObject([{ type: 'warning', message: warningText }]);
    unmount();
  });

  it('end-to-end producer + consumer: AgentRunEventCollector forwards toolCallId/requestId/reason to useAssistantFeedbackEvents', () => {
    const { unmount } = renderHook(() => useAssistantFeedbackEvents(vi.fn()));
    const collector = new AgentRunEventCollector({
      sessionId: 's1',
      emitToolWarning: (data) => {
        emitEvent({ type: 'tool_warning', sessionId: 's1', data });
      },
    });

    const dispatch = (event: AgentEvent) => {
      // Simulate real stream where warning arrives after tool_call_end (or even if tool_call_end was missed)
      collector.observe(event, true);
    };

    // 1) First call fails with real error, second call is denied by user -> collector emits reason='USER_DENIED' + requestId + toolCallId -> suppressed even without forwarding tool_call_end to renderer
    dispatch({ type: 'tool_call_start', data: { id: 'tc-e2e-1', name: 'image_generate', arguments: {} } });
    dispatch({ type: 'tool_call_end', data: { toolCallId: 'tc-e2e-1', success: false, error: 'HTTP 502' } });
    dispatch({ type: 'tool_call_start', data: { id: 'tc-e2e-2', name: 'image_generate', arguments: {} } });
    dispatch({
      type: 'permission_request',
      data: { id: 'perm-e2e-deny', sessionId: 's1', tool: 'image_generate', type: 'command', details: {}, timestamp: 1_700_000_000_000 },
    });
    dispatch({
      type: 'permission_request',
      data: { id: 'perm-e2e-deny', sessionId: 's1', tool: 'image_generate', type: 'command', details: {}, timestamp: 1_700_000_000_000, resolved: true, decision: 'deny' },
    });
    dispatch({
      type: 'tool_call_end',
      data: {
        toolCallId: 'tc-e2e-2',
        success: false,
        error: 'Permission denied by user',
        metadata: {
          denialSource: 'user',
          hostReason: { code: HostReasonCode.PermissionDeniedByUser, modelText: 'denied' },
        },
      },
    });
    expect(useToastStore.getState().toasts).toHaveLength(0);

    // 2) Third call is approved and fails with real upstream timeout -> collector emits toolCallId + requestId + reason='TOOL_TIMEOUT' -> toast MUST appear
    dispatch({ type: 'tool_call_start', data: { id: 'tc-e2e-3', name: 'image_generate', arguments: {} } });
    dispatch({
      type: 'permission_request',
      data: { id: 'perm-e2e-allow', sessionId: 's1', tool: 'image_generate', type: 'command', details: {}, timestamp: 1_700_000_000_001, resolved: true, decision: 'once' },
    });
    dispatch({
      type: 'tool_call_end',
      data: {
        toolCallId: 'tc-e2e-3',
        success: false,
        error: 'network timeout',
        metadata: { failureCode: 'TOOL_TIMEOUT' },
      },
    });
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0]?.type).toBe('warning');
    expect(useToastStore.getState().toasts[0]?.message).toContain('「生成图片」连续 3 次没有成功');
    unmount();
  });
});
