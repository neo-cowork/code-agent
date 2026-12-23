// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const createSession = vi.fn();
const switchSession = vi.fn();
const invokeDomain = vi.fn();

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({ createSession, switchSession }),
  },
}));

// ipcService 走全量 mock（真模块 import 期就要 window/Electron）
vi.mock('../../../src/renderer/services/ipcService', () => ({
  invokeDomain: (...args: unknown[]) => invokeDomain(...args),
  default: {
    invokeDomain: (...args: unknown[]) => invokeDomain(...args),
    on: () => () => {},
  },
}));

import { goToExpertThread } from '../../../src/renderer/utils/inviteExpert';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';

const SESSION_MAP_KEY = 'app:activeAgentIdBySession';

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({
    showCapabilityHub: true,
    pendingRoleChatSeed: null,
    activeAgentId: null,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('inviteExpert 新建链路（经 goToExpertThread 无 thread 进入）', () => {
  beforeEach(() => {
    invokeDomain.mockResolvedValue({ sessionId: null });
  });

  it('passes the draft memory opt-out when opening a home', async () => {
    const previous = useComposerStore.getState();
    try {
      useComposerStore.setState({ activeScopeKey: 'draft', draftMemoryOff: true });
      invokeDomain.mockResolvedValue({ kind: 'home', sessionId: 'private' });
      await goToExpertThread('writer');
      expect(invokeDomain).toHaveBeenCalledWith(expect.anything(), 'resolveExpertHome',
        expect.objectContaining({ roleId: 'writer', memoryMode: 'off' }));
    } finally {
      useComposerStore.setState(previous);
    }
  });

  it('建会话并把角色落盘到 per-session map，seed 写入待发通道', async () => {
    invokeDomain.mockResolvedValue({ kind: 'home', sessionId: 'session_new_1' });
    await goToExpertThread('牧之', { seed: '帮我梳理需求', title: '牧之' });

    expect(createSession).not.toHaveBeenCalled();
    expect(switchSession).toHaveBeenCalledWith('session_new_1');
    const map = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) ?? '{}');
    expect(map['session_new_1']).toBe('牧之');

    const state = useAppStore.getState();
    expect(state.showCapabilityHub).toBe(false);
    expect(state.activeAgentId).toBe('牧之');
    expect(state.pendingRoleChatSeed).toBe('帮我梳理需求');
  });

  it('无 seed 只建绑定会话，不写待发消息', async () => {
    invokeDomain.mockResolvedValue({ kind: 'home', sessionId: 'session_new_2' });
    await goToExpertThread('溯真');
    expect(useAppStore.getState().pendingRoleChatSeed).toBeNull();
    const map = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) ?? '{}');
    expect(map['session_new_2']).toBe('溯真');
  });

  it('建会话失败时不绑定不写 seed', async () => {
    createSession.mockResolvedValue(null);
    await goToExpertThread('青禾', { seed: 'x' });
    expect(localStorage.getItem(SESSION_MAP_KEY)).toBeNull();
    expect(useAppStore.getState().pendingRoleChatSeed).toBeNull();
  });
});

describe('goToExpertThread', () => {
  it('已有专家主 thread：切到那条会话续聊，不新建会话', async () => {
    invokeDomain.mockResolvedValue({ kind: 'home', sessionId: 'session_expert_1' });
    await goToExpertThread('牧之', { title: '牧之' });

    expect(invokeDomain).toHaveBeenCalledWith(expect.anything(), 'resolveExpertHome', { roleId: '牧之', title: '牧之' });
    expect(switchSession).toHaveBeenCalledWith('session_expert_1');
    expect(createSession).not.toHaveBeenCalled();
    // 绑定缓存保持一致（切过去的会话仍按这位专家路由）
    const map = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) ?? '{}');
    expect(map['session_expert_1']).toBe('牧之');
    expect(useAppStore.getState().showCapabilityHub).toBe(false);
    expect(useAppStore.getState().pendingRoleChatSeed).toBeNull();
  });

  it('已有 thread + seed（引用条点击）：续上后以该句发起', async () => {
    invokeDomain.mockResolvedValue({ kind: 'home', sessionId: 'session_expert_2' });
    await goToExpertThread('牧之', { seed: '帮我梳理需求', title: '牧之' });

    expect(switchSession).toHaveBeenCalledWith('session_expert_2');
    expect(createSession).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingRoleChatSeed).toBe('帮我梳理需求');
  });

  it('cancelling the chooser leaves the session, seed and binding alone', async () => {
    const chooser = await import('../../../src/renderer/components/features/expert/ExpertHomeChooser');
    vi.spyOn(chooser, 'chooseExpertHome').mockResolvedValueOnce(undefined);
    invokeDomain.mockResolvedValue({ kind: 'choose', candidates: [] });
    await goToExpertThread('牧之', { seed: 'x' });
    expect(invokeDomain).toHaveBeenCalledOnce();
    expect(switchSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(useAppStore.getState().pendingRoleChatSeed).toBeNull();
    expect(localStorage.getItem(SESSION_MAP_KEY)).toBeNull();
  });

  it('never creates a duplicate on IPC failure', async () => {
    invokeDomain.mockRejectedValue(new Error('ipc down'));
    await goToExpertThread('牧之', { title: '牧之' });
    expect(switchSession).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
  });
});
