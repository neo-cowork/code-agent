// @vitest-environment jsdom

import React from 'react';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import type { ChatSendDelivery } from '../../../src/renderer/utils/chatSendState';

const sendMessageMock = vi.hoisted(() => vi.fn<() => Promise<ChatSendDelivery | undefined>>(async () => undefined));
const ipcInvokeMock = vi.hoisted(() => vi.fn(async () => undefined));
const settingsInvokeMock = vi.hoisted(() => vi.fn<() => Promise<unknown>>(async () => { throw new Error('test boundary'); }));
const effectiveModelInvokeMock = vi.hoisted(() => vi.fn(async (_payload?: unknown): Promise<unknown> => null));

const sessionState = {
  currentSessionId: 'session-1' as string | null,
  hasOlderMessages: false,
  isLoadingOlder: false,
  loadOlderMessages: vi.fn(async () => {}),
  sessions: [
    {
      id: 'session-1',
      title: '继续推进 Phase 5',
      modelConfig: { provider: 'openai', model: 'gpt-5.4' },
      createdAt: Date.now() - 20_000,
      updatedAt: Date.now() - 5_000,
      workingDirectory: '/repo/code-agent',
      messageCount: 6,
      turnCount: 2,
      workbenchSnapshot: {
        summary: '工作区 · Browser',
        labels: ['工作区', 'Browser'],
        recentToolNames: ['browser_action'],
      },
    },
  ] as unknown[],
  sessionRuntimes: new Map([
    ['session-1', { sessionId: 'session-1', status: 'paused', activeAgentCount: 0, contextHealth: null, lastActivityAt: Date.now() - 3_000 }],
  ]),
  backgroundSessions: [],
  pendingUserQuestionsBySessionId: new Map<string, unknown[]>(),
  moveToBackground: vi.fn(async () => true),
};

const appState = {
  showPreviewPanel: false,
  activeAgentId: null as string | null,
  consumeNextExpert: vi.fn(),
  workingDirectory: '/repo/other',
  goalRuns: {},
  setTaskPlan: vi.fn(),
  setShowSettings: vi.fn(),
  openSettingsTab: vi.fn(),
  openModelSettings: vi.fn(),
};

const registerMessageActions = vi.hoisted(() => vi.fn());

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign(
    (selector?: (state: typeof appState) => unknown) => selector ? selector(appState) : appState,
    {
      getState: () => ({
        ...appState,
        setWorkingDirectory: vi.fn(),
      }),
    },
  ),
}));

vi.mock('../../../src/renderer/stores/composerStore', () => ({
  useComposerStore: (selector?: (state: { buildContext: () => object; hydrateFromSession: (...args: unknown[]) => void }) => unknown) => selector
    ? selector({
      buildContext: () => ({}),
      hydrateFromSession: vi.fn(),
    })
    : {
      buildContext: () => ({}),
      hydrateFromSession: vi.fn(),
    },
}));

vi.mock('../../../src/renderer/stores/sessionStore', async (importOriginal) => ({
  // 纯谓词（isBlankNewSession 等）走真实实现：NewSessionWelcome 用它判「这是不是真新会话」，
  // 打桩会让空态首屏的消歧在这里测成空气。
  ...(await importOriginal<typeof import('../../../src/renderer/stores/sessionStore')>()),
  useSessionStore: Object.assign(
    (selector?: (state: typeof sessionState) => unknown) => selector ? selector(sessionState) : sessionState,
    {
      subscribe: vi.fn(() => () => {}),
      getState: () => ({
        ...sessionState,
        clearPendingUserQuestion: (request: { id: string; sessionId?: string }) => {
          const sessionId = request.sessionId ?? sessionState.currentSessionId;
          if (!sessionId) return;
          const next = new Map(sessionState.pendingUserQuestionsBySessionId);
          next.set(sessionId, (next.get(sessionId) ?? []).filter((item) => (
            (item as { id?: string }).id !== request.id
          )));
          sessionState.pendingUserQuestionsBySessionId = next;
        },
      }),
    },
  ),
}));

vi.mock('../../../src/renderer/services/ipcService', () => {
  const ipc = {
    invoke: ipcInvokeMock,
    // getTree：输入框上方的代理行读的是代理树快照，与本组设置/模型断言无关，给空快照
    invokeDomain: (_domain: string, action: string, payload?: unknown) => action === 'getEffectiveModel'
      ? effectiveModelInvokeMock(payload)
      : action === 'getTree' ? Promise.resolve(null) : settingsInvokeMock(),
    on: vi.fn(() => () => {}),
  };
  return { default: ipc, ipcService: ipc };
});

vi.mock('../../../src/renderer/stores/taskStore', () => ({
  useTaskStore: (selector?: (state: { sessionStates: Record<string, unknown> }) => unknown) =>
    selector ? selector({ sessionStates: { 'session-1': { status: 'idle' } } }) : { sessionStates: { 'session-1': { status: 'idle' } } },
}));

vi.mock('../../../src/renderer/stores/modeStore', () => ({
  useModeStore: (selector?: (state: { isPaused: boolean; setIsPaused: (...args: unknown[]) => void }) => unknown) => selector
    ? selector({ isPaused: false, setIsPaused: vi.fn() })
    : { isPaused: false, setIsPaused: vi.fn() },
}));

const swarmStoreState = {
  launchRequests: [] as unknown[],
  statistics: { totalTokens: 0 },
  // D1：ChatView 用这三项判断「主 loop idle 但成员还在跑」
  agents: [] as Array<{ status: string }>,
  isRunning: false,
  activeSessionId: undefined as string | undefined,
};

vi.mock('../../../src/renderer/stores/swarmStore', () => ({
  useSwarmStore: (selector?: (state: typeof swarmStoreState) => unknown) =>
    selector ? selector(swarmStoreState) : swarmStoreState,
  // 判定抽成了共享 selector（ChatView 与成员条同一真源），整模块 mock 必须一并导出，
  // 否则 ChatView 渲染即抛 "No export is defined on the mock"。
  selectHasStoppableSwarmWork: (
    state: typeof swarmStoreState,
    sessionId?: string | null,
  ) => Boolean(sessionId)
    && state.activeSessionId === sessionId
    && (state.isRunning || state.agents.some(
      (agent) => agent.status === 'running' || agent.status === 'ready' || agent.status === 'pending',
    )),
}));

vi.mock('../../../src/renderer/stores/neoWorkCardStore', () => {
  const state = { loadForConversation: vi.fn(async () => {}), continuationTarget: null };
  return {
    ensureNeoWorkCardLiveUpdates: vi.fn(),
    isNeoWorkCardAwaitingRuntimeTerminal: () => false,
    NEO_WORK_CARD_LIVE_REFRESH_MS: 1_000,
    selectNeoWorkCardDetailsForConversation: () => [],
    useNeoWorkCardStore: Object.assign(
      (selector: (value: typeof state) => unknown) => selector(state),
      { getState: () => state },
    ),
  };
});

vi.mock('../../../src/renderer/stores/localBridgeStore', () => ({
  useLocalBridgeStore: () => ({
    status: 'connected',
    version: '0.1.0',
    workingDirectory: '/repo/other',
  }),
}));

vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: (selector?: (state: { register: (...args: unknown[]) => void; unregister: () => void }) => unknown) => selector
    ? selector({ register: registerMessageActions, unregister: vi.fn() })
    : { register: registerMessageActions, unregister: vi.fn() },
}));

vi.mock('../../../src/renderer/hooks/useAgent', () => ({
  useAgent: () => ({
    messages: [],
    isProcessing: false,
    sendMessage: sendMessageMock,
    cancel: vi.fn(async () => {}),
    researchDetected: null,
    dismissResearchDetected: vi.fn(),
    isInterrupting: false,
  }),
}));

vi.mock('../../../src/renderer/hooks/useTurnProjection', () => ({
  useTurnProjection: () => ({ turns: [] }),
}));

vi.mock('../../../src/renderer/hooks/useTurnExecutionClarity', () => ({
  useTurnExecutionClarity: (projection: unknown) => projection,
}));

vi.mock('../../../src/renderer/components/features/chat/TurnBasedTraceView', () => ({
  TurnBasedTraceView: () => React.createElement('div', null, 'trace-view'),
}));

vi.mock('../../../src/renderer/components/brand/PlanetSphere', () => ({
  PlanetSphere: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/ActiveConversationRewindBanner', () => ({
  ActiveConversationRewindBanner: () => null,
}));

vi.mock('../../../src/renderer/components/features/surfaceExecution/SurfaceExecutionChatPanel', () => ({
  SurfaceExecutionChatPanel: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/ChatInput', () => ({
  ChatInput: React.forwardRef<unknown, {
    onSend: (envelope: { content: string; context: object }) => Promise<boolean>;
    placeholder?: string;
  }>(({ onSend, placeholder }, _ref) => {
    const [value, setValue] = React.useState('');
    return React.createElement(
      'form',
      {
        'data-testid': 'chat-input',
        onSubmit: (event: React.FormEvent) => {
          event.preventDefault();
          const context = appState.activeAgentId ? { preferredAgentId: appState.activeAgentId } : {};
          void onSend({ content: value, context }).then((accepted) => {
            if (accepted) setValue('');
          });
        },
      },
      React.createElement('input', {
        'aria-label': 'chat-input-field',
        value,
        placeholder,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => setValue(event.target.value),
      }),
      React.createElement('button', { type: 'submit' }, '发送'),
      React.createElement('span', null, 'chat-input'),
    );
  }),
}));

vi.mock('../../../src/renderer/components/features/chat/ChatInput/useFileUpload', () => ({
  useFileUpload: () => ({
    processFile: vi.fn(async () => null),
    processFolderEntry: vi.fn(async () => null),
  }),
}));

vi.mock('../../../src/renderer/components/features/chat/TaskStatusBar', () => ({
  TaskStatusBar: () => React.createElement('div', null, 'task-status-bar'),
}));

vi.mock('../../../src/renderer/components/features/chat/LocalBridgePrompt', () => ({
  LocalBridgePrompt: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/BridgeUpdatePrompt', () => ({
  BridgeUpdatePrompt: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/DirectoryPickerModal', () => ({
  DirectoryPickerModal: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/ChatSearchBar', () => ({
  ChatSearchBar: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/InlineStrip', () => ({
  InlineStrip: () => null,
}));

vi.mock('../../../src/renderer/components/PreviewPanel', () => ({
  PreviewPanel: () => null,
}));

vi.mock('../../../src/renderer/components/features/chat/SemanticResearchIndicator', () => ({
  SemanticResearchIndicator: () => null,
}));

vi.mock('../../../src/renderer/components/RewindPanel', () => ({
  RewindPanel: () => null,
}));

vi.mock('../../../src/renderer/utils/platform', () => ({
  isWebMode: () => false,
}));

const locale = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { languages } = await import('../../../src/renderer/i18n');
  return { useI18n: () => ({ t: languages[locale.language], language: locale.language }) };
});

import { ChatView, buildDefaultSuggestions } from '../../../src/renderer/components/ChatView';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

import { useAuthStore } from '../../../src/renderer/stores/authStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';

beforeEach(() => {
  useAuthStore.setState({ isAuthenticated: true, showAuthModal: false });
  sendMessageMock.mockClear();
  appState.openSettingsTab.mockClear();
  appState.openModelSettings.mockClear();
  locale.language = 'zh';
  useToastStore.setState({ toasts: [] });
  window.domainAPI = { invoke: vi.fn(async () => ({ success: true, data: null })) } as typeof window.domainAPI;
  settingsInvokeMock.mockReset().mockRejectedValue(new Error('test boundary'));
  effectiveModelInvokeMock.mockReset().mockResolvedValue(null);
});
afterEach(() => { cleanup(); window.domainAPI = undefined; });

const defaultSuggestions = buildDefaultSuggestions(zh);

describe('ChatView session shell', () => {
  it('keeps session actions out of the chat body', () => {
    const html = renderToStaticMarkup(React.createElement(ChatView));

    expect(html).toContain('task-status-bar');
    expect(html).toContain('chat-input');
    expect(html).toContain('flex-1 min-h-0 flex overflow-hidden relative');
    expect(html).toContain('flex-1 min-h-0 flex flex-col min-w-0');
    expect(html).toContain('flex-1 min-h-0 overflow-hidden');
    // 2026-08-06 拍板：会话带了上下文（这个夹具带工作区 /repo/code-agent）就不摆通用
    // 建议卡——用户是带着目的进来的，周报/纪要这类与他手上的事无关的卡是噪音。
    // 建议卡本身的内容契约（4 条、标题、prompt）由本文件下方独立用例继续守着。
    expect(html).not.toContain('写一份本周工作周报');
    expect(html).not.toContain('整理一份会议纪要');
    expect(html).not.toContain('分析一组销售数据');
    expect(html).not.toContain('搜一份竞品简报');
    // 2026-08-01 起：这个夹具是**历史**会话（有标题、有消息计数），空态首屏不再给它
    // 通用欢迎页——冷启动自动恢复的历史会话此前与真新会话不可区分，用户以为自己新开
    // 了一条，首条消息接进了旧会话。会话标题因此获准出现在这一句消歧文案里；
    // 「会话操作不进聊天正文」的原意由本用例其余断言继续守着。
    expect(html).not.toContain('想完成什么？');
    expect(html).toContain('继续上次的会话：继续推进 Phase 5');
    // 批C2：tooltip 不再回显完整路径（内部路径泄漏面），上下文标签只读显示项目名
    // （2026-07-29：目录 chip 入口删除，目录选择收进侧栏「项目」区新建项目流程）。
    expect(html).toContain('项目会话 · code-agent');
    expect(html).not.toContain('welcome-directory-chip');
    expect(html).not.toContain('继承工作区：/repo/code-agent');
    expect(html).toContain('继承：工作区 · Browser · 最近工具 browser_action');
    expect(html).not.toContain('/repo/other');
  });

  it('does not fall back to stale app workspace for blank new sessions (and shows no context badge)', () => {
    const originalSessions = sessionState.sessions;
    sessionState.sessions = [{
      ...(originalSessions[0] as Record<string, unknown>),
      workingDirectory: undefined,
    }];

    try {
      const html = renderToStaticMarkup(React.createElement(ChatView));

      // 纯对话（默认形态）不再显示「空白会话」上下文标签——用户反馈看不懂、是噪音。
      expect(html).not.toContain('空白会话');
      // 关键：绝不能错误继承上一个项目/工作区的上下文。
      expect(html).not.toContain('继承：工作区 · Browser');
      expect(html).not.toContain('项目会话 · other');
      expect(html).not.toContain('/repo/other');
    } finally {
      sessionState.sessions = originalSessions;
    }
  });

  it('keeps starter prompts concrete enough for a first-turn deliverable', () => {
    expect(defaultSuggestions).toHaveLength(4);
    expect(defaultSuggestions.map((item) => item.title)).toEqual([
      '写一份本周工作周报',
      '整理一份会议纪要',
      '分析一组销售数据',
      '搜一份竞品简报',
    ]);

    for (const suggestion of defaultSuggestions) {
      expect(suggestion.prompt).not.toMatch(/如果|先问|先确认|和我对齐|补充信息|信息还不全/);
      expect(suggestion.prompt).toMatch(/写|整理|分析|调研|输出|给出|联网/);
    }

    expect(defaultSuggestions[0].prompt).toContain('发给主管的周报');
    expect(defaultSuggestions[1].prompt).toContain('正式会议纪要');
    expect(defaultSuggestions[2].prompt).toContain('月度销售数据');
    expect(defaultSuggestions[3].prompt).toContain('附来源链接');
  });

  // 职场交付卡的自足性契约（zh/en 双语）：prompt 非空、不带「先问我」话术、
  // 点名自己的交付物种、并且内置示例素材——用户不传文件第一轮就能拿到成品。
  it('keeps starter prompts self-sufficient in both zh and en', () => {
    const enSuggestions = buildDefaultSuggestions(en);
    expect(enSuggestions).toHaveLength(4);

    const deliverablePatterns = [
      { zh: /周报|Word|\.docx/i, en: /status report|Word|\.docx/i },
      { zh: /会议纪要/, en: /minutes/i },
      { zh: /销售数据|Excel|\.xlsx/i, en: /sales|Excel|\.xlsx/i },
      { zh: /竞品简报/, en: /competitor brief/i },
    ];
    const packs = [
      { language: 'zh', suggestions: defaultSuggestions, askFirst: /如果|先问|先确认|和我对齐|补充信息|信息还不全|请告诉我|需要我提供/, sample: /示例素材|示例场景/, tail: /不要问我任何问题/ },
      { language: 'en', suggestions: enSuggestions, askFirst: /please (provide|share|confirm|upload)|let me know|could you clarify|do you want me to/i, sample: /sample (input|scenario)/, tail: /without asking me any questions/ },
    ] as const;

    for (const { language, suggestions, askFirst, sample, tail } of packs) {
      suggestions.forEach((suggestion, index) => {
        expect(suggestion.title, `${language}[${index}] title`).toBeTruthy();
        expect(suggestion.description, `${language}[${index}] description`).toBeTruthy();
        expect(suggestion.prompt.length, `${language}[${index}] prompt non-empty`).toBeGreaterThan(0);
        expect(suggestion.prompt, `${language}[${index}] no ask-first phrasing`).not.toMatch(askFirst);
        // 每张卡点名自己的交付物种 + 内置示例素材 + 收尾不追问
        expect(suggestion.prompt).toMatch(deliverablePatterns[index][language === 'zh' ? 'zh' : 'en']);
        expect(suggestion.prompt, `${language}[${index}] embeds sample material`).toMatch(sample);
        expect(suggestion.prompt, `${language}[${index}] house-style tail`).toMatch(tail);
      });
    }

    // 卡片文案不暴露内部派发实现；小范围调研由 host 的触发策略收口。
    const internalDispatchTerms = /子代理|团队成员|sub[- ]?agents?|team members?/i;
    for (const suggestion of [...defaultSuggestions, ...enSuggestions]) {
      expect(suggestion.prompt).not.toMatch(internalDispatchTerms);
    }

    expect(defaultSuggestions[0].description).toMatch(/Word|\.docx/i);
    expect(defaultSuggestions[2].description).toMatch(/Excel|\.xlsx/i);
    expect(enSuggestions[0].description).toMatch(/Word|\.docx/i);
    expect(enSuggestions[2].description).toMatch(/Excel|\.xlsx/i);
  });

  it('pending 提问时输入区仍可见可输入，发送继续走普通 ChatView 消息链路', async () => {
    sendMessageMock.mockClear();
    sessionState.pendingUserQuestionsBySessionId = new Map([[
      'session-1',
      [{
        id: 'question-pending',
        sessionId: 'session-1',
        timestamp: 1,
        questions: [{
          header: '方案',
          question: '选哪个？',
          options: [
            { label: 'A', description: 'a' },
            { label: 'B', description: 'b' },
          ],
        }],
      }],
    ]]);

    try {
      window.domainAPI = {
        invoke: vi.fn(async () => ({ success: true, data: null })),
      } as typeof window.domainAPI;
      render(React.createElement(ChatView));

      expect(screen.getByTestId('decision-slot')).toBeTruthy();
      expect(screen.getByTestId('user-question-card')).toBeTruthy();
      const input = screen.getByLabelText('chat-input-field');
      expect(input.closest('.hidden')).toBeNull();
      fireEvent.change(input, { target: { value: '先补一句上下文' } });
      expect((input as HTMLInputElement).value).toBe('先补一句上下文');
      fireEvent.submit(screen.getByTestId('chat-input'));

      await waitFor(() => {
        expect(sendMessageMock).toHaveBeenCalledWith(expect.objectContaining({
          content: '先补一句上下文',
        }));
      });
    } finally {
      cleanup();
      window.domainAPI = undefined;
      sessionState.pendingUserQuestionsBySessionId = new Map();
    }
  });

  it('null session without a skipped question leaves the default composer placeholder', () => {
    const originalSessionId = sessionState.currentSessionId;
    sessionState.currentSessionId = null;
    try {
      render(React.createElement(ChatView));
      const input = screen.getByLabelText('chat-input-field') as HTMLInputElement;
      expect(input.placeholder).not.toBe(zh.userQuestion.skippedPlaceholder);
      expect(input.placeholder).toBe('');
    } finally {
      sessionState.currentSessionId = originalSessionId;
    }
  });

  it('跳过提问后只改输入区 placeholder，下一条普通消息发出后恢复', async () => {
    sendMessageMock.mockClear();
    ipcInvokeMock.mockClear();
    sessionState.pendingUserQuestionsBySessionId = new Map([[
      'session-1',
      [{
        id: 'question-skipped',
        sessionId: 'session-1',
        timestamp: 1,
        questions: [{
          header: '方案',
          question: '选哪个？',
          options: [
            { label: 'A', description: 'a' },
            { label: 'B', description: 'b' },
          ],
        }],
      }],
    ]]);

    try {
      window.domainAPI = {
        invoke: vi.fn(async () => ({ success: true, data: null })),
      } as typeof window.domainAPI;
      render(React.createElement(ChatView));
      fireEvent.click(screen.getByRole('button', { name: zh.userQuestion.skip }));

      const input = screen.getByLabelText('chat-input-field') as HTMLInputElement;
      await waitFor(() => expect(input.placeholder).toBe(zh.userQuestion.skippedPlaceholder));
      expect(screen.queryByTestId('user-question-card')).toBeNull();

      fireEvent.change(input, { target: { value: '按我刚补充的要求继续' } });
      fireEvent.submit(screen.getByTestId('chat-input'));
      await waitFor(() => expect(sendMessageMock).toHaveBeenCalledOnce());
      await waitFor(() => expect(input.placeholder).toBe(''));
    } finally {
      cleanup();
      window.domainAPI = undefined;
      sessionState.pendingUserQuestionsBySessionId = new Map();
    }
  });
});


describe('ChatView send authentication', () => {
  const prompt = 'Summarize the risks of a four-day working week';
  const configuredModel = {
    models: {
      default: 'xiaomi', defaultProvider: 'xiaomi',
      providers: { xiaomi: { enabled: true, apiKeyConfigured: true } },
    },
  };

  it.each(['sent', 'steered', 'failed'] as const)('handles a guest selection when host delivery is %s', async (outcome) => {
    const { useAppStore } = await vi.importActual<typeof import('../../../src/renderer/stores/appStore')>(
      '../../../src/renderer/stores/appStore',
    );
    const store = useAppStore.getState();
    const sessionId = 'session-1';
    const options = { metadata: { expertThread: { roleId: 'owner', setAt: 42 } } };
    store.syncActiveAgentForSession(sessionId, options);
    store.setActiveAgentId('guest');
    appState.activeAgentId = useAppStore.getState().activeAgentId;
    appState.consumeNextExpert.mockImplementation(store.consumeNextExpert);
    settingsInvokeMock.mockResolvedValue(configuredModel);
    sendMessageMock.mockResolvedValueOnce({ outcome });

    try {
      render(React.createElement(ChatView));
      const input = screen.getByLabelText('chat-input-field');
      fireEvent.change(input, { target: { value: prompt } });
      fireEvent.submit(screen.getByTestId('chat-input'));

      await waitFor(() => expect(sendMessageMock).toHaveBeenCalledWith(expect.objectContaining({
        content: prompt,
        context: expect.objectContaining({ preferredAgentId: 'guest' }),
      })));
      if (outcome === 'sent') {
        await waitFor(() => expect(useAppStore.getState().activeAgentId).toBe('owner'));
      } else {
        expect(appState.consumeNextExpert).not.toHaveBeenCalled();
        expect(useAppStore.getState().activeAgentId).toBe('guest');
      }
    } finally {
      appState.activeAgentId = null;
      appState.consumeNextExpert.mockReset();
      store.clearActiveAgentForSession(sessionId);
      store.syncActiveAgentForSession(null);
    }
  });

  it.each(['sent', 'steered', 'failed'] as const)('retries a failed message with its guest when delivery is %s', async (outcome) => {
    const expertState = Object.assign(appState, {
      activeAgentId: 'guest', activeAgentOwnerId: 'owner', activeAgentSessionKey: 'session-1',
    });
    sendMessageMock.mockResolvedValueOnce({ outcome });
    try {
      render(React.createElement(ChatView));
      const retry = registerMessageActions.mock.lastCall?.[0] as (content: string, context?: { clientMessageId?: string }) => void;
      await act(async () => { retry(prompt, { clientMessageId: 'failed-message' }); });

      expect(sendMessageMock).toHaveBeenLastCalledWith(expect.objectContaining({
        content: prompt, clientMessageId: 'failed-message', context: expect.objectContaining({ preferredAgentId: 'guest' }),
      }), undefined);
      if (outcome === 'sent') expect(appState.consumeNextExpert).toHaveBeenCalledWith('session-1', 'guest');
      else expect(appState.consumeNextExpert).not.toHaveBeenCalled();
    } finally {
      Object.assign(expertState, { activeAgentId: null, activeAgentOwnerId: undefined, activeAgentSessionKey: undefined });
      appState.consumeNextExpert.mockReset();
    }
  });

  it.each([
    ['different expert A', 'guest', { outcome: 'queued' as const, queuedInputId: 'q-1', code: 'RUN_SETTLED' as const, message: '', acceptedPreferredAgentId: 'expert-a' }],
    ['missing acceptedPreferredAgentId', 'guest', { outcome: 'queued' as const, queuedInputId: 'q-1', code: 'RUN_SETTLED' as const, message: '' }],
    ['null acceptedPreferredAgentId', 'guest', { outcome: 'queued' as const, queuedInputId: 'q-1', code: 'RUN_SETTLED' as const, message: '', acceptedPreferredAgentId: null }],
    ['matching expert guest', 'owner', { outcome: 'queued' as const, queuedInputId: 'q-1', code: 'RUN_SETTLED' as const, message: '', acceptedPreferredAgentId: 'guest' }],
  ])('ordinary send queued with %s leaves active expert as %s', async (_label, expectedActive, delivery) => {
    const { useAppStore } = await vi.importActual<typeof import('../../../src/renderer/stores/appStore')>(
      '../../../src/renderer/stores/appStore',
    );
    const store = useAppStore.getState();
    const sessionId = 'session-1';
    const options = { metadata: { expertThread: { roleId: 'owner', setAt: 42 } } };
    store.syncActiveAgentForSession(sessionId, options);
    store.setActiveAgentId('guest');
    appState.activeAgentId = useAppStore.getState().activeAgentId;
    appState.consumeNextExpert.mockImplementation(store.consumeNextExpert);
    settingsInvokeMock.mockResolvedValue(configuredModel);
    sendMessageMock.mockResolvedValueOnce(delivery);

    try {
      render(React.createElement(ChatView));
      const input = screen.getByLabelText('chat-input-field');
      fireEvent.change(input, { target: { value: prompt } });
      fireEvent.submit(screen.getByTestId('chat-input'));

      await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());
      await waitFor(() => expect(useAppStore.getState().activeAgentId).toBe(expectedActive));
    } finally {
      appState.activeAgentId = null;
      appState.consumeNextExpert.mockReset();
      store.clearActiveAgentForSession(sessionId);
      store.syncActiveAgentForSession(null);
    }
  });

  it.each([
    ['different expert A', false, { outcome: 'queued' as const, queuedInputId: 'q-1', code: 'RUN_SETTLED' as const, message: '', acceptedPreferredAgentId: 'expert-a' }],
    ['matching expert guest', true, { outcome: 'queued' as const, queuedInputId: 'q-1', code: 'RUN_SETTLED' as const, message: '', acceptedPreferredAgentId: 'guest' }],
  ])('retry queued with %s clears guest: %s', async (_label, shouldClear, delivery) => {
    const expertState = Object.assign(appState, {
      activeAgentId: 'guest', activeAgentOwnerId: 'owner', activeAgentSessionKey: 'session-1',
    });
    sendMessageMock.mockResolvedValueOnce(delivery);
    try {
      render(React.createElement(ChatView));
      const retry = registerMessageActions.mock.lastCall?.[0] as (content: string, context?: { clientMessageId?: string }) => void;
      await act(async () => { retry(prompt, { clientMessageId: 'failed-message' }); });

      if (shouldClear) expect(appState.consumeNextExpert).toHaveBeenCalledWith('session-1', 'guest');
      else expect(appState.consumeNextExpert).not.toHaveBeenCalled();
    } finally {
      Object.assign(expertState, { activeAgentId: null, activeAgentOwnerId: undefined, activeAgentSessionKey: undefined });
      appState.consumeNextExpert.mockReset();
    }
  });

  it('late ordinary-send receipt for session-1 does not clear session-2 selection after switching', async () => {
    const { useAppStore } = await vi.importActual<typeof import('../../../src/renderer/stores/appStore')>(
      '../../../src/renderer/stores/appStore',
    );
    const store = useAppStore.getState();
    const opts1 = { metadata: { expertThread: { roleId: 'owner-1', setAt: 42 } } };
    const opts2 = { metadata: { expertThread: { roleId: 'owner-2', setAt: 43 } } };
    store.syncActiveAgentForSession('session-1', opts1);
    store.setActiveAgentId('guest');
    appState.activeAgentId = 'guest';
    appState.consumeNextExpert.mockImplementation(store.consumeNextExpert);
    settingsInvokeMock.mockResolvedValue(configuredModel);

    let resolveSend!: (value: ChatSendDelivery | undefined) => void;
    sendMessageMock.mockImplementationOnce(
      () => new Promise<ChatSendDelivery | undefined>((resolve) => { resolveSend = resolve; }),
    );

    try {
      render(React.createElement(ChatView));
      fireEvent.change(screen.getByLabelText('chat-input-field'), { target: { value: prompt } });
      fireEvent.submit(screen.getByTestId('chat-input'));
      await waitFor(() => expect(sendMessageMock).toHaveBeenCalled());

      store.syncActiveAgentForSession('session-2', opts2);
      store.setActiveAgentId('guest');

      await act(async () => {
        resolveSend({ outcome: 'queued', queuedInputId: 'q-late', code: 'RUN_SETTLED', message: '', acceptedPreferredAgentId: 'guest' });
        await Promise.resolve();
      });

      expect(useAppStore.getState().activeAgentId).toBe('guest');
      store.syncActiveAgentForSession('session-1', opts1);
      expect(useAppStore.getState().activeAgentId).toBe('owner-1');
    } finally {
      appState.activeAgentId = null;
      appState.consumeNextExpert.mockReset();
      store.clearActiveAgentForSession('session-1');
      store.clearActiveAgentForSession('session-2');
      store.syncActiveAgentForSession(null);
    }
  });

  const managedModel = {
    models: {
      ...configuredModel.models,
      default: 'custom-team-relay',
      providers: {
        ...configuredModel.models.providers,
        'custom-team-relay': { enabled: true, managedByCloud: true, apiKeyConfigured: true },
      },
    },
  };

  for (const { name, authenticated, settings } of [
    { name: 'signed in path unchanged', authenticated: true, settings: configuredModel },
    { name: 'signed in + cloud-managed default sends unchanged', authenticated: true, settings: managedModel },
    { name: 'signed out + local model configured sends without auth modal', authenticated: false, settings: configuredModel },
  ]) {
    it(name, async () => {
      useAuthStore.setState({ isAuthenticated: authenticated });
      settingsInvokeMock.mockResolvedValue(settings);
      render(React.createElement(ChatView));
      const input = screen.getByLabelText('chat-input-field') as HTMLInputElement;
      fireEvent.change(input, { target: { value: prompt } });
      fireEvent.submit(screen.getByTestId('chat-input'));
      await waitFor(() => expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: prompt })));
      await waitFor(() => expect(input.value).toBe(''));
      expect(useAuthStore.getState().showAuthModal).toBe(false);
      expect(appState.openSettingsTab).not.toHaveBeenCalled();
    });
  }

  for (const { name, settings } of [
    { name: 'no model', settings: { models: { providers: {} } } },
    { name: 'cloud-managed default with stored credentials and a local alternative', settings: managedModel },
    { name: 'cloud-managed default without exposed credentials', settings: {
      models: { ...managedModel.models, providers: { 'custom-team-relay': { enabled: true, managedByCloud: true } } },
    } },
    { name: 'disabled default provider', settings: { models: { ...configuredModel.models, providers: { xiaomi: { enabled: false, apiKeyConfigured: true } } } } },
    { name: 'default provider without credentials', settings: { models: { ...configuredModel.models, providers: { xiaomi: { enabled: true, apiKeyConfigured: false } } } } },
  ]) {
    it(`signed out + ${name} opens modal, does not send, preserves draft`, async () => {
      useAuthStore.setState({ isAuthenticated: false });
      settingsInvokeMock.mockResolvedValue(settings);
      render(React.createElement(ChatView));
      const input = screen.getByLabelText('chat-input-field') as HTMLInputElement;
      fireEvent.change(input, { target: { value: prompt } });
      fireEvent.submit(screen.getByTestId('chat-input'));
      await waitFor(() => {
        expect(sendMessageMock).not.toHaveBeenCalled();
        expect(useAuthStore.getState().showAuthModal).toBe(true);
      });
      expect(input.value).toBe(prompt);
    });
  }

  it('signed out settings lookup failure retains login gate and draft', async () => {
    useAuthStore.setState({ isAuthenticated: false });
    render(React.createElement(ChatView));
    const input = screen.getByLabelText('chat-input-field') as HTMLInputElement;
    fireEvent.change(input, { target: { value: prompt } });
    fireEvent.submit(screen.getByTestId('chat-input'));
    await waitFor(() => expect(useAuthStore.getState().showAuthModal).toBe(true));
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(input.value).toBe(prompt);
  });
});


describe('ChatView missing API Key notice', () => {
  it.each([
    ['en', 'openai'],
    ['zh', 'openai'],
    ['en', 'custom-meeting'],
    ['zh', 'custom-meeting'],
  ] as const)('opens the setup page as the only prompt for %s/%s', async (language, provider) => {
    locale.language = language;
    settingsInvokeMock.mockResolvedValue({ models: { default: provider, defaultProvider: 'deepseek', providers: {} } });
    render(React.createElement(ChatView));
    fireEvent.change(screen.getByLabelText('chat-input-field'), { target: { value: '把 notes.txt 的会议记录整理成三个要点' } });
    fireEvent.submit(screen.getByTestId('chat-input'));
    await waitFor(() => expect(appState.openModelSettings).toHaveBeenCalledExactlyOnceWith(provider));
    expect(appState.openSettingsTab).not.toHaveBeenCalled();
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect((screen.getByLabelText('chat-input-field') as HTMLInputElement).value).toContain('notes.txt');
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('without a session, names the unkeyed default and opens its provider settings', async () => {
    const originalSessionId = sessionState.currentSessionId;
    sessionState.currentSessionId = null;
    try {
      settingsInvokeMock.mockResolvedValue({ models: { default: 'openai', providers: { deepseek: { enabled: true, apiKeyConfigured: true } } } });
      render(React.createElement(ChatView));
      fireEvent.submit(screen.getByTestId('chat-input'));
      await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toBe(
        zh.modelSetup.missingApiKeyWithAlternatives.replace('{provider}', 'OpenAI'),
      ));
      expect(appState.openModelSettings).toHaveBeenCalledExactlyOnceWith('openai');
      expect(appState.openSettingsTab).not.toHaveBeenCalled();
      expect(effectiveModelInvokeMock).not.toHaveBeenCalled();
      expect(sendMessageMock).not.toHaveBeenCalled();
    } finally {
      sessionState.currentSessionId = originalSessionId;
    }
  });
});

describe('ChatView effective session model gate', () => {
  const prompt = 'Summarize these three notes into a weekly report';

  function submitPrompt() {
    render(React.createElement(ChatView));
    fireEvent.change(screen.getByLabelText('chat-input-field'), { target: { value: prompt } });
    fireEvent.submit(screen.getByTestId('chat-input'));
  }

  it('session override keyed + default unkeyed sends without a toast', async () => {
    settingsInvokeMock.mockResolvedValue({ models: { default: 'openai', providers: {
      openai: { enabled: true }, xiaomi: { enabled: true, apiKeyConfigured: true },
    } } });
    effectiveModelInvokeMock.mockResolvedValue({ provider: 'xiaomi', model: 'mimo-v2.6-flash', adaptive: false });
    submitPrompt();
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: prompt })));
    expect(effectiveModelInvokeMock).toHaveBeenCalledWith({ sessionId: 'session-1' });
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(appState.openModelSettings).not.toHaveBeenCalled();
  });

  it('default keyed + override unkeyed blocks and names the override provider', async () => {
    settingsInvokeMock.mockResolvedValue({ models: { default: 'xiaomi', providers: {
      xiaomi: { enabled: true, apiKeyConfigured: true }, openai: { enabled: true },
    } } });
    effectiveModelInvokeMock.mockResolvedValue({ provider: 'openai', model: 'gpt-5.5', adaptive: false });
    submitPrompt();
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toBe(
      zh.modelSetup.missingApiKeyWithAlternatives.replace('{provider}', 'OpenAI'),
    ));
    expect(appState.openModelSettings).toHaveBeenCalledExactlyOnceWith('openai');
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('opens one setup destination for the effective provider when no model is configured', async () => {
    settingsInvokeMock.mockResolvedValue({ models: { default: 'openai', providers: {
      openai: { enabled: true }, claude: { enabled: true },
    } } });
    effectiveModelInvokeMock.mockResolvedValue({ provider: 'claude', model: 'claude-sonnet-4-6', adaptive: false });
    submitPrompt();
    await waitFor(() => expect(appState.openModelSettings).toHaveBeenCalledExactlyOnceWith('claude'));
    expect(useToastStore.getState().toasts).toEqual([]);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('adaptive override falls back to the keyed default and sends', async () => {
    settingsInvokeMock.mockResolvedValue({ models: { default: 'xiaomi', providers: {
      xiaomi: { enabled: true, apiKeyConfigured: true }, openai: { enabled: true },
    } } });
    effectiveModelInvokeMock.mockResolvedValue({ provider: 'openai', model: 'gpt-5.5', adaptive: true });
    submitPrompt();
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: prompt })));
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  it('effective-model IPC failure falls back to the unkeyed default', async () => {
    settingsInvokeMock.mockResolvedValue({ models: { default: 'openai', providers: {
      openai: { enabled: true }, xiaomi: { enabled: true, apiKeyConfigured: true },
    } } });
    effectiveModelInvokeMock.mockRejectedValue(new Error('IPC unavailable'));
    submitPrompt();
    await waitFor(() => expect(useToastStore.getState().toasts.at(-1)?.message).toContain('OpenAI'));
    expect(appState.openModelSettings).toHaveBeenCalledExactlyOnceWith('openai');
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it('signed out + keyed session model sends without the login wall', async () => {
    useAuthStore.setState({ isAuthenticated: false });
    settingsInvokeMock.mockResolvedValue({ models: { default: 'openai', providers: {
      openai: { enabled: true }, xiaomi: { enabled: true, apiKeyConfigured: true },
    } } });
    effectiveModelInvokeMock.mockResolvedValue({ provider: 'xiaomi', model: 'mimo-v2.6-flash', adaptive: false });
    submitPrompt();
    await waitFor(() => expect(sendMessageMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ content: prompt })));
    expect(useAuthStore.getState().showAuthModal).toBe(false);
    expect((screen.getByLabelText('chat-input-field') as HTMLInputElement).value).toBe('');
  });
});
