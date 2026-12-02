import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { IPC_DOMAINS } from '../../../src/shared/ipc/domains';
import { initializeAuthStore, useAuthStore } from '../../../src/renderer/stores/authStore';
import { useSessionListLoadStore } from '../../../src/renderer/stores/sessionListPagination';
import {
  initializeSessionStore,
  reloadSessionsForAuthChange,
  useSessionStore,
} from '../../../src/renderer/stores/sessionStore';

const chat = {
  id: 'chat-1',
  title: 'Notes summary',
  modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
  messageCount: 1,
  turnCount: 1,
  createdAt: 1,
  updatedAt: 2,
};

const message = {
  id: 'm1',
  role: 'user' as const,
  content: 'Summarize these notes',
  timestamp: 2,
};

const user = { id: 'user-1', email: 'user@example.test' };
let listStateAtRequest: ReturnType<typeof useSessionListLoadStore.getState> | undefined;

const invoke = vi.fn(async (domain: string, action: string) => {
  if (domain === IPC_DOMAINS.AUTH && action === 'getStatus') {
    return { success: true, data: { user, isAuthenticated: true, isLoading: false } };
  }
  if (domain === IPC_DOMAINS.SESSION) {
    if (action === 'list') {
      listStateAtRequest = useSessionListLoadStore.getState();
      return { success: true, data: [] };
    }
    if (action === 'create') {
      return { success: true, data: { ...chat, id: 'blank-1', messageCount: 0, turnCount: 0 } };
    }
    if (action === 'load') {
      return { success: true, data: { ...chat, messages: [message], todos: [] } };
    }
  }
  return { success: true, data: null };
});

function expectOpenChatPreserved(): void {
  const { currentSessionId, messages } = useSessionStore.getState();
  const sessionActions = invoke.mock.calls
    .filter(([domain]) => domain === IPC_DOMAINS.SESSION)
    .map(([, action]) => action);

  expect(sessionActions).toContain('list');
  expect(currentSessionId).toBe('chat-1');
  expect(messages).toEqual([message]);
  expect(sessionActions).not.toContain('create');
  expect(sessionActions).not.toContain('load');
}

describe('empty session list during an auth refresh', () => {
  beforeEach(async () => {
    vi.stubGlobal('window', {
      domainAPI: { invoke },
      electronAPI: { on: vi.fn(() => () => {}) },
    });
    // Give session initialization an open chat so it has no reason to create a draft.
    useSessionStore.setState({ currentSessionId: chat.id });
    await initializeSessionStore();
    useSessionStore.setState({ currentSessionId: chat.id, sessions: [chat], messages: [message] });
    invoke.mockClear();
    listStateAtRequest = undefined;
  });

  afterEach(() => vi.unstubAllGlobals());

  it('Case A preserves the open chat on an explicit same-user reload', async () => {
    await reloadSessionsForAuthChange({ principalChanged: false });

    expectOpenChatPreserved();
  });

  it('Case B preserves the open chat on the first signed-in auth status', async () => {
    useAuthStore.setState({ hasResolvedStatus: false, user: null, isAuthenticated: false });
    await initializeAuthStore();

    // Auth initialization starts the reload without awaiting it. Wait for list processing.
    await vi.waitFor(() => {
      const listState = useSessionListLoadStore.getState();
      expect(listStateAtRequest).toBeDefined();
      expect(listState).not.toBe(listStateAtRequest);
      expect(listState).toMatchObject({ settled: true, loading: false, error: false });
    });
    expect(useAuthStore.getState().user).toEqual(user);
    expectOpenChatPreserved();
  });
});
