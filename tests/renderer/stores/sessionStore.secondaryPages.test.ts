// 二级页架构批 C（PR-C1）：二级页迁进右侧内容区后侧栏常驻可点，
// 「落到某个会话」必须让二级页让位——收在 switchSession / executeCreateSession
// 两个 chokepoint，而不是在 20+ 个调用点逐个抄。这里把这条契约钉死。
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import type { Message, Session, TodoItem } from '../../../src/shared/contract';

const mockDomainInvoke = vi.fn();
const mockInvoke = vi.fn();

const OPEN_PAGES = {
  showPromptManager: true,
  showActivityPanel: true,
  showTimeCapabilityCenter: true,
  showDesktopPanel: true,
  showLab: true,
  showProjectSpacePage: true,
  projectSpaceCreateRequested: true,
  activeInternalFeatureId: 'feature',
  cronCenterJobDetailRequested: { jobId: 'job' },
  showCapabilityHub: true,
  showLibraryPanel: true,
  showCronCenter: true,
  showLocalOpsPanel: true,
  showInAppValidation: true,
  showProjectCollaborationPage: true,
  expertDetailRoleId: 'researcher',
} as const;

function readPageFlags() {
  const s = useAppStore.getState();
  return Object.fromEntries(Object.keys(OPEN_PAGES).map((key) => [key, s[key as keyof typeof OPEN_PAGES]]));
}

const ALL_CLOSED = {
  showPromptManager: false,
  showActivityPanel: false,
  showTimeCapabilityCenter: false,
  showDesktopPanel: false,
  showLab: false,
  showProjectSpacePage: false,
  projectSpaceCreateRequested: false,
  activeInternalFeatureId: null,
  cronCenterJobDetailRequested: null,
  showCapabilityHub: false,
  showLibraryPanel: false,
  showCronCenter: false,
  showLocalOpsPanel: false,
  showInAppValidation: false,
  showProjectCollaborationPage: false,
  expertDetailRoleId: null,
};

const persisted: Session & { messages: Message[]; todos: TodoItem[] } = {
  id: 'session-1',
  title: '历史会话',
  modelConfig: { provider: 'xiaomi', model: 'mimo-v2.5-pro', apiKey: '', maxTokens: 16384 },
  createdAt: 1,
  updatedAt: 2,
  messages: [],
  todos: [],
  status: 'completed',
};

describe('落到会话时二级页让位', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (globalThis as Record<string, unknown>).window = {
      domainAPI: { invoke: mockDomainInvoke },
      electronAPI: { invoke: mockInvoke, on: vi.fn(() => () => {}), off: vi.fn() },
    };
    mockDomainInvoke.mockImplementation(async (domain: string, action: string) => {
      if (domain === IPC_DOMAINS.AGENT && action === 'applyNewTaskPermissionModeToDraft') {
        return { success: true, data: null };
      }
      if (action === 'claimBlankSession') return { success: true, data: true };
      if (domain === IPC_DOMAINS.SESSION && action === 'getMessages') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.SESSION && action === 'load') return { success: true, data: persisted };
      if (domain === IPC_DOMAINS.SESSION && action === 'getSessionTasks') return { success: true, data: [] };
      if (domain === IPC_DOMAINS.SESSION && action === 'create') {
        return { success: true, data: { ...persisted, id: 'session-new', title: '新对话', status: 'idle' } };
      }
      return { success: false, error: { message: 'unexpected domain call' } };
    });
    mockInvoke.mockResolvedValue(null);
    useSessionStore.setState({
      sessions: [],
      currentSessionId: null,
      messages: [],
      todos: [],
      streamSnapshot: null,
      isLoading: false,
      error: null,
      unreadSessionIds: new Set<string>(),
      runningSessionIds: new Set<string>(),
      sessionRuntimes: new Map(),
      backgroundSessions: [],
      hasOlderMessages: false,
      isLoadingOlder: false,
      sessionDesignBriefs: new Map(),
    });
    useAppStore.setState({ ...OPEN_PAGES, showSettings: false, settingsReturnTo: null });
  });

  it('switchSession 关掉互斥表里全部二级页', async () => {
    await useSessionStore.getState().switchSession('session-1');
    expect(readPageFlags()).toEqual(ALL_CLOSED);
  });

  it('点当前会话（switchSession 早退分支）同样关二级页', async () => {
    useSessionStore.setState({ currentSessionId: 'session-1' });
    await useSessionStore.getState().switchSession('session-1');
    // 早退没走加载分支，但页必须已经让位——否则从二级页点当前会话回不去
    expect(mockDomainInvoke).not.toHaveBeenCalled();
    expect(readPageFlags()).toEqual(ALL_CLOSED);
  });

  it('新建会话关掉互斥表里全部二级页', async () => {
    await useSessionStore.getState().createSession('新会话', { workingDirectory: null });
    expect(readPageFlags()).toEqual(ALL_CLOSED);
  });

  it.each(['fresh', 'reuse'])('New Chat exits Settings to an empty chat (%s)', async (mode) => {
    const { createSession } = useSessionStore.getState();
    if (mode === 'reuse') {
      expect(await createSession('新对话')).toMatchObject({ id: 'session-new' });
      mockDomainInvoke.mockClear();
    }
    useAppStore.setState({ ...ALL_CLOSED, showSettings: true, settingsReturnTo: 'cronCenter' });
    const focus = useAppStore.getState().composerFocusNonce;

    const session = await createSession('新对话');

    expect(session?.id).toBe('session-new');
    expect(useSessionStore.getState()).toMatchObject({
      currentSessionId: session?.id, messages: [], isLoading: false, isCreatingSession: false, error: null,
    });
    expect(useAppStore.getState()).toMatchObject({ showSettings: false, settingsReturnTo: null });
    expect(readPageFlags()).toEqual(ALL_CLOSED);
    const createCall = [IPC_DOMAINS.SESSION, 'create', expect.anything()];
    if (mode === 'reuse') {
      expect(mockDomainInvoke).toHaveBeenCalledWith(IPC_DOMAINS.SESSION, 'getMessages', { sessionId: session?.id });
      expect(mockDomainInvoke).not.toHaveBeenCalledWith(...createCall);
      expect(useAppStore.getState().composerFocusNonce).toBeGreaterThan(focus);
    } else {
      expect(mockDomainInvoke).toHaveBeenCalledWith(...createCall);
    }
  });

  it('工作流创建目标会话时保留宿主二级页', async () => {
    useAppStore.setState({ showSettings: true, settingsReturnTo: 'cronCenter' });
    await useSessionStore.getState().createSession('工作流目标', {
      workingDirectory: '/project-a',
      preserveSecondaryPages: true,
    });
    expect(readPageFlags()).toEqual(OPEN_PAGES);
    expect(useAppStore.getState()).toMatchObject({ showSettings: true, settingsReturnTo: 'cronCenter' });
  });
});
