// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HostReasonCode } from '../../../src/shared/contract';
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
            resolved: true,
            decision: 'deny',
          },
          {
            id: 'perm-old-2',
            tool: 'Bash',
            type: 'command',
            details: {},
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
            resolved: true,
            decision: 'deny',
          },
          {
            id: 'req-allowed',
            tool: 'image_generate',
            type: 'command',
            details: {},
            resolved: true,
            decision: 'allow',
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
});
