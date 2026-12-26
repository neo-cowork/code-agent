import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelMessage } from '../../../src/shared/contract/channel';
import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';

const sessionManager = vi.hoisted(() => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  getMessages: vi.fn(),
  updateSession: vi.fn(),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManager,
}));

const taskManager = vi.hoisted(() => ({
  getOrchestrator: vi.fn(),
  setSessionContext: vi.fn(),
  reconcileSessionContextIfIdle: vi.fn(),
  getOrCreateCurrentOrchestrator: vi.fn(),
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => taskManager,
}));

/** 编排器缺省在主目录跑（TaskManager 给的 getHomeDir），没记目录的渠道会话就该记下这个。 */
function fakeOrchestrator(workingDirectory: string) {
  return { getWorkingDirectory: () => workingDirectory, setWorkingDirectory: vi.fn() };
}

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => ({
    getAccount: () => ({ id: 'account-1', name: 'Feishu', type: 'feishu' }),
  }),
}));

interface BindingKey {
  accountId: string;
  chatId: string;
  threadId: string;
  ingressAuth: string;
}

interface BindingStore {
  get(key: BindingKey): string | undefined;
  set(key: BindingKey, sessionId: string): void;
  delete(key: BindingKey): void;
}

function bindingKey(key: BindingKey): string {
  return JSON.stringify([key.accountId, key.chatId, key.threadId, key.ingressAuth]);
}

function createBindingStore(): BindingStore {
  const bindings = new Map<string, string>();
  return {
    get: (key) => bindings.get(bindingKey(key)),
    set: (key, sessionId) => bindings.set(bindingKey(key), sessionId),
    delete: (key) => { bindings.delete(bindingKey(key)); },
  };
}

function createMessage(threadId: string): ChannelMessage {
  return {
    id: `message-${threadId}`,
    channelId: 'feishu-1',
    sender: { id: 'sender', name: 'Sender' },
    context: { chatId: 'chat-1', chatType: 'group', threadId },
    content: 'hello',
    timestamp: 1,
    ingressAuth: 'paired',
  };
}

const configService = {
  getSettings: () => ({ model: {} }),
};

describe('ChannelAgentBridge session continuity', () => {
  beforeEach(() => {
    sessionManager.createSession.mockReset();
    sessionManager.getSession.mockReset();
    sessionManager.createSession.mockImplementation(async () => {
      const id = `session-${sessionManager.createSession.mock.calls.length}`;
      return { id };
    });
    sessionManager.getSession.mockImplementation(async (sessionId: string) => ({ id: sessionId }));
  });

  it('creates independent sessions for two threads in the same chat', async () => {
    const bindingStore = createBindingStore();
    const bridge = new ChannelAgentBridge({ configService, bindingStore } as never);
    const harness = bridge as unknown as {
      getSessionKey(accountId: string, message: ChannelMessage): string;
      getOrCreateChannelSessionId(
        sessionKey: string,
        accountId: string,
        message: ChannelMessage,
      ): Promise<string>;
    };
    const first = createMessage('thread-1');
    const second = createMessage('thread-2');

    const firstId = await harness.getOrCreateChannelSessionId(
      harness.getSessionKey('account-1', first), 'account-1', first,
    );
    const secondId = await harness.getOrCreateChannelSessionId(
      harness.getSessionKey('account-1', second), 'account-1', second,
    );

    expect(firstId).not.toBe(secondId);
    expect(sessionManager.createSession).toHaveBeenCalledTimes(2);
  });

  it('restores the persisted session in a fresh bridge instance', async () => {
    const bindingStore = createBindingStore();
    const message = createMessage('thread-1');
    const createBridge = () => new ChannelAgentBridge({
      configService,
      bindingStore,
    } as never) as unknown as {
      getSessionKey(accountId: string, message: ChannelMessage): string;
      getOrCreateChannelSessionId(
        sessionKey: string,
        accountId: string,
        message: ChannelMessage,
      ): Promise<string>;
    };

    const firstBridge = createBridge();
    const sessionKey = firstBridge.getSessionKey('account-1', message);
    const originalId = await firstBridge.getOrCreateChannelSessionId(sessionKey, 'account-1', message);

    const restartedBridge = createBridge();
    const restoredId = await restartedBridge.getOrCreateChannelSessionId(sessionKey, 'account-1', message);

    expect(restoredId).toBe(originalId);
    expect(sessionManager.createSession).toHaveBeenCalledTimes(1);
  });
});

// N-FIX-PARKED-APPROVAL-CHANNEL-WRITE-VOIDED-ON-RESTART-FU1 r2：真飞书会话 working_directory 一直为空，重启 hydrate 按
// args_unavailable（session working directory unavailable）把忠实的停车写审批作废。桥在编排器就绪时记下它实际在用的
// 目录（只补空）；不换成默认工作目录 ~/Neo——那会让 run 的 cwd 兜底成写边界，IM 写操作免批准直接执行（真跑实测）。
describe('ChannelAgentBridge records the channel session working directory', () => {
  type OrchestratorHarness = {
    getSessionKey(accountId: string, message: ChannelMessage): string;
    getOrCreateChannelOrchestrator(sessionKey: string, accountId: string, message: ChannelMessage): Promise<unknown>;
  };
  const harness = () => new ChannelAgentBridge({ configService, bindingStore: createBindingStore() } as never) as unknown as OrchestratorHarness;
  const run = (bridge: OrchestratorHarness) => {
    const message = createMessage('thread-1');
    return bridge.getOrCreateChannelOrchestrator(bridge.getSessionKey('account-1', message), 'account-1', message);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    sessionManager.createSession.mockImplementation(async () => ({ id: 'session-channel' }));
    sessionManager.getMessages.mockResolvedValue([]);
    sessionManager.updateSession.mockResolvedValue(undefined);
    taskManager.getOrchestrator.mockReturnValue(undefined);
  });

  it('records the directory a new channel session actually runs in, without moving it', async () => {
    sessionManager.getSession.mockResolvedValue({ id: 'session-channel', messages: [] });
    const orchestrator = fakeOrchestrator('/home/someone');
    taskManager.getOrCreateCurrentOrchestrator.mockReturnValue(orchestrator);

    expect(await run(harness())).toBe(orchestrator);
    expect(sessionManager.updateSession).toHaveBeenCalledTimes(1);
    expect(sessionManager.updateSession).toHaveBeenCalledWith('session-channel', {
      workingDirectory: '/home/someone',
      updatedAt: expect.any(Number),
    });
    expect(orchestrator.setWorkingDirectory).not.toHaveBeenCalled();
  });

  it('does not re-set a recorded default directory (no LSP / skill watcher restart on the home folder)', async () => {
    sessionManager.getSession.mockResolvedValue({ id: 'session-channel', messages: [], workingDirectory: '/home/someone' });
    const orchestrator = fakeOrchestrator('/home/someone');
    taskManager.getOrCreateCurrentOrchestrator.mockReturnValue(orchestrator);

    await run(harness());
    expect(orchestrator.setWorkingDirectory).not.toHaveBeenCalled();
    expect(sessionManager.updateSession).not.toHaveBeenCalled();
  });

  it('still applies a folder the user chose for the channel session', async () => {
    sessionManager.getSession.mockResolvedValue({ id: 'session-channel', messages: [], workingDirectory: '/projects/report' });
    const orchestrator = fakeOrchestrator('/home/someone');
    taskManager.getOrCreateCurrentOrchestrator.mockReturnValue(orchestrator);

    await run(harness());
    expect(orchestrator.setWorkingDirectory).toHaveBeenCalledWith('/projects/report');
    expect(sessionManager.updateSession).not.toHaveBeenCalled();
  });

  it('records the directory of an orchestrator another entry already created', async () => {
    sessionManager.getSession.mockResolvedValue({ id: 'session-channel', messages: [] });
    const persisted = [{ id: 'web-user', role: 'user', content: 'from web', timestamp: 2 }];
    sessionManager.getMessages.mockResolvedValue(persisted);
    const orchestrator = fakeOrchestrator('/home/someone');
    taskManager.getOrchestrator.mockReturnValue(orchestrator);

    expect(await run(harness())).toBe(orchestrator);
    expect(taskManager.reconcileSessionContextIfIdle).toHaveBeenCalledWith('session-channel', persisted);
    expect(sessionManager.updateSession).toHaveBeenCalledWith('session-channel', {
      workingDirectory: '/home/someone',
      updatedAt: expect.any(Number),
    });
  });

  it('keeps handling the message when the directory cannot be recorded', async () => {
    sessionManager.getSession.mockResolvedValue({ id: 'session-channel', messages: [] });
    sessionManager.updateSession.mockRejectedValue(new Error('database is locked'));
    const orchestrator = fakeOrchestrator('/home/someone');
    taskManager.getOrCreateCurrentOrchestrator.mockReturnValue(orchestrator);

    await expect(run(harness())).resolves.toBe(orchestrator);
  });
});
