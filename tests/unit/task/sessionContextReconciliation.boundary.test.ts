// Rows persisted by another entry point can carry a compaction boundary that the resident
// history has not seen. Reconciling them must honour it the way a cold load does: the history
// the next run uses holds the marker, its named survivors and the uncovered tail, while rows
// the boundary does not name are left exactly as the merge produced them.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';

const sessionManagerState = vi.hoisted(() => ({
  addMessageToSession: vi.fn(),
  updateMessage: vi.fn(),
  getSession: vi.fn(),
}));

const dbState = vi.hoisted(() => ({
  db: {
    isReady: true,
    updateSession: vi.fn(),
    getSession: vi.fn(() => undefined),
  },
}));

const orchestratorMocks = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  resumeExistingDurableRun: vi.fn(),
  interruptAndContinue: vi.fn(),
  cancel: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  setSessionId: vi.fn(),
  setPlanningService: vi.fn(),
  setMessages: vi.fn(),
  getMessages: vi.fn(() => [] as Message[]),
  isProcessing: vi.fn(() => false),
  setWorkingDirectory: vi.fn(),
  setWorkspaceScopeAuthority: vi.fn(),
  handlePermissionResponse: vi.fn(),
  getPendingPermissionRequests: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {
    sendMessage = (...args: unknown[]) => orchestratorMocks.sendMessage(...args);
    resumeExistingDurableRun = (...args: unknown[]) => orchestratorMocks.resumeExistingDurableRun(...args);
    interruptAndContinue = (...args: unknown[]) => orchestratorMocks.interruptAndContinue(...args);
    cancel = () => orchestratorMocks.cancel();
    pause = () => orchestratorMocks.pause();
    resume = () => orchestratorMocks.resume();
    setSessionId = (...args: unknown[]) => orchestratorMocks.setSessionId(...args);
    setPlanningService = (...args: unknown[]) => orchestratorMocks.setPlanningService(...args);
    setMessages = (...args: unknown[]) => orchestratorMocks.setMessages(...args);
    getMessages = () => orchestratorMocks.getMessages();
    isProcessing = () => orchestratorMocks.isProcessing();
    setWorkingDirectory = (...args: unknown[]) => orchestratorMocks.setWorkingDirectory(...args);
    setWorkspaceScopeAuthority = (...args: unknown[]) => orchestratorMocks.setWorkspaceScopeAuthority(...args);
    handlePermissionResponse = (...args: unknown[]) => orchestratorMocks.handlePermissionResponse(...args);
    getPendingPermissionRequests = () => orchestratorMocks.getPendingPermissionRequests();
  },
}));

vi.mock('../../../src/host/platform', () => ({
  app: { getPath: () => '/tmp' },
  AppWindow: { getAllWindows: () => [] },
  broadcastToRenderer: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManagerState,
  notificationService: {
    notifyNeedsInput: vi.fn(),
    notifyTaskComplete: vi.fn(),
  },
}));

vi.mock('../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => sessionManagerState,
}));

vi.mock('../../../src/host/task/backgroundTaskSessionContext', () => ({
  getBackgroundTaskSessionContext: (sessionId: string) => sessionManagerState.getSession(sessionId),
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => dbState.db,
}));

import { TaskManager } from '../../../src/host/task/TaskManager';

function row(id: string, role: Message['role'], fields: Partial<Message> = {}): Message {
  return { id, role, content: id, timestamp: 1, ...fields };
}

function marker(compactedMessageIds: string[], kept: { survivors?: string[]; preserved?: string[] } = {}): Message {
  return row('m', 'system', {
    timestamp: 9,
    compaction: {
      type: 'compaction', content: '[Context Handoff]', timestamp: 9, source: 'auto_threshold',
      compactedMessageCount: compactedMessageIds.length, compactedTokenCount: 600, compactedMessageIds,
      ...(kept.survivors ? { survivorMessageIds: kept.survivors } : {}),
      ...(kept.preserved ? { preservedMessageIds: kept.preserved } : {}),
    },
  });
}

const historyForNextRun = () =>
  (orchestratorMocks.setMessages.mock.calls.at(-1)?.[0] as Message[] | undefined)?.map(message => message.id);

describe('TaskManager.reconcileSessionContextIfIdle with a persisted compaction boundary', () => {
  let manager: TaskManager;

  beforeEach(() => {
    vi.clearAllMocks();
    orchestratorMocks.getMessages.mockReturnValue([]);
    orchestratorMocks.isProcessing.mockReturnValue(false);
    manager = new TaskManager({ maxConcurrentTasks: 1 });
    manager.initialize({ configService: {} as never, onAgentEvent: vi.fn() });
  });

  it('drops the rows the boundary covers when merging web rows into an idle resident history', () => {
    const a = row('a', 'user');
    const b = row('b', 'assistant');
    const m = marker(['a', 'b', 'c']);
    const t = row('t', 'user');
    const persisted = [a, b, row('c', 'user'), m, t];
    manager.setSessionContext('session-resident', [a, b]);
    orchestratorMocks.getMessages.mockReturnValue([a, b]);
    orchestratorMocks.setMessages.mockClear();

    expect(manager.reconcileSessionContextIfIdle('session-resident', persisted)).toBe(true);

    expect(historyForNextRun()).toEqual(['m', 't']);
    expect(persisted.map(message => message.id)).toEqual(['a', 'b', 'c', 'm', 't']);
  });

  it('keeps the survivors the boundary names, directly after the marker', () => {
    const b = row('b', 'user');
    const m = marker(['a', 'b', 'c'], { survivors: ['b'] });
    manager.setSessionContext('session-resident', [row('a', 'user'), b]);
    orchestratorMocks.getMessages.mockReturnValue([row('a', 'user'), b]);
    orchestratorMocks.setMessages.mockClear();

    expect(manager.reconcileSessionContextIfIdle('session-resident', [row('a', 'user'), b, row('c', 'user'), m, row('t', 'user')])).toBe(true);

    expect(historyForNextRun()).toEqual(['m', 'b', 't']);
  });

  it('leaves live rows the boundary does not name exactly where the merge put them', () => {
    const channelUser = row('channel-user', 'user');
    const channelAssistant = row('channel-assistant', 'assistant');
    const liveMeta = row('live-meta', 'user', { isMeta: true, timestamp: 2.5 });
    const m = marker(['channel-user', 'channel-assistant']);
    manager.setSessionContext('session-resident', [channelUser, channelAssistant]);
    orchestratorMocks.getMessages.mockReturnValue([channelUser, channelAssistant, liveMeta]);
    orchestratorMocks.setMessages.mockClear();

    expect(manager.reconcileSessionContextIfIdle('session-resident', [channelUser, channelAssistant, m, row('web-user', 'user')])).toBe(true);

    expect(historyForNextRun()).toEqual(['live-meta', 'm', 'web-user']);
  });

  it('puts a marker that loads behind its preserved tail back in front of it', () => {
    const a = row('a', 'user');
    const b = row('b', 'assistant');
    const t = row('t', 'user');
    const m = marker(['a', 'b'], { preserved: ['t'] });
    manager.setSessionContext('session-resident', [a, b]);
    orchestratorMocks.getMessages.mockReturnValue([a, b]);
    orchestratorMocks.setMessages.mockClear();

    // The marker was written after the tail it preserved, so it loads last.
    expect(manager.reconcileSessionContextIfIdle('session-resident', [a, b, t, m])).toBe(true);

    expect(historyForNextRun()).toEqual(['m', 't']);
  });

  it('still refuses while the resident orchestrator is processing', () => {
    manager.setSessionContext('session-resident', [row('a', 'user')]);
    orchestratorMocks.setMessages.mockClear();
    orchestratorMocks.isProcessing.mockReturnValue(true);

    expect(manager.reconcileSessionContextIfIdle('session-resident', [row('a', 'user'), marker(['a'])])).toBe(false);

    expect(orchestratorMocks.setMessages).not.toHaveBeenCalled();
  });
});
