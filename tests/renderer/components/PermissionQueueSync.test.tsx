// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { PermissionRequest } from '../../../src/shared/contract';
import { createHttpCodeAgentAPI } from '../../../src/renderer/api/httpTransport';
import { PermissionQueueSync } from '../../../src/renderer/hooks/agent/effects/usePermissionQueueEffects';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { getSessionWaitingDetail } from '../../../src/renderer/utils/sessionNeedsInput';

class TestEventSource {
  static current: TestEventSource;
  onmessage: ((event: { data: string }) => void) | null = null;

  constructor() {
    TestEventSource.current = this;
  }

  close() {}
}

afterEach(() => {
  cleanup();
  delete window.codeAgentAPI;
  vi.unstubAllGlobals();
  useAppStore.setState(useAppStore.getInitialState());
  useSessionStore.setState({ currentSessionId: null });
});

it('shows the sidebar approval state while Automation is open without a ChatView', () => {
  vi.stubGlobal('EventSource', TestEventSource);
  window.codeAgentAPI = createHttpCodeAgentAPI('http://localhost:8180');
  const sessionId = 'automation-approval-session';
  useSessionStore.setState({ currentSessionId: sessionId });
  useAppStore.setState({ showCronCenter: true });
  render(<PermissionQueueSync />);

  const request: PermissionRequest = {
    id: 'terminal-approval', sessionId, type: 'command', tool: 'Bash',
    details: { command: 'rm old-draft.txt' }, timestamp: 100,
  };
  act(() => {
    TestEventSource.current.onmessage?.({
      data: JSON.stringify({
        channel: 'agent:event',
        args: { type: 'permission_request', sessionId, streamEpoch: 'http:automation', seq: 1, data: request },
      }),
    });
  });

  const state = useAppStore.getState();
  expect(state.showCronCenter).toBe(true);
  expect(state.pendingPermissionRequest).toEqual(request);
  expect(getSessionWaitingDetail(sessionId, { permissionState: state })).toEqual({ kind: 'permission' });
});
