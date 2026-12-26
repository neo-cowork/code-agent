// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useAssistantFeedbackEvents } from '../../../src/renderer/components/features/chat/useAssistantFeedbackEvents';
import { useToastStore } from '../../../src/renderer/hooks/useToast';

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
  useSessionStore: { getState: () => ({ currentSessionId: 'active' }) },
}));

describe('chat tool failure warning', () => {
  it.each([
    '「生成图片」连续 2 次没有成功。可以让我重试，或换个说法再试。',
    '"Generate an image" failed 2 times in a row. You can ask me to retry, or rephrase the request.',
  ])('shows only the active chat’s safe copy: %s', (message) => {
    useToastStore.setState({ toasts: [] });
    const { unmount } = renderHook(() => useAssistantFeedbackEvents(vi.fn()));
    const emit = (sessionId: string, text: string) => listeners.get('agent:event')?.({
      type: 'tool_warning', sessionId,
      data: { sessionId, code: 'tool_failure_streak', toolName: 'image_generate', count: 2, message: text },
    });
    emit('other', message);
    emit('active', 'per_request [{"error":"Minimal abstract background"}]');
    expect(useToastStore.getState().toasts).toHaveLength(0);
    emit('active', message);
    expect(useToastStore.getState().toasts).toMatchObject([{ type: 'warning', message }]);
    unmount();
    expect(listeners.has('agent:event')).toBe(false);
  });
});
