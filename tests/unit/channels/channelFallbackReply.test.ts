import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelMessage } from '../../../src/shared/contract/channel';

const state = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  behavior: 'whitespace' as 'whitespace' | 'failure',
  upstreamError: '',
  orchestrator: undefined as {
    getMessages: () => Array<{ role: string; content: string }>;
    sendMessage: ReturnType<typeof vi.fn>;
    isProcessing: () => boolean;
    setWorkingDirectory: ReturnType<typeof vi.fn>;
    getWorkingDirectory: () => string;
  } | undefined,
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => sessionManager,
}));

vi.mock('../../../src/host/task', () => ({
  getTaskManager: () => taskManager,
}));

vi.mock('../../../src/host/channels/channelManager', () => ({
  getChannelManager: () => channelManager,
}));

vi.mock('../../../src/host/services/media/audioTranscriptionService', () => ({
  transcribeAudioFile: vi.fn(async () => ({ ok: false })),
}));

vi.mock('../../../src/host/tools/dispatch/toolDefinitions', () => ({
  getAllToolDefinitions: () => [],
}));

vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getDb: () => null }),
}));

vi.mock('../../../src/host/services/roleAssets/roleReportDelivery', () => ({
  RoleReportDelivery: class {},
}));

import { ChannelAgentBridge } from '../../../src/host/channels/channelAgentBridge';

const sessionManager = vi.hoisted(() => ({
  createSession: vi.fn(),
  getSession: vi.fn(),
  updateSession: vi.fn(async () => undefined),
}));

const taskManager = vi.hoisted(() => ({
  getOrchestrator: vi.fn(() => undefined),
  setSessionContext: vi.fn(),
  getOrCreateCurrentOrchestrator: vi.fn(() => state.orchestrator),
}));

const sendText = vi.hoisted(() => vi.fn<(content: string) => Promise<{ success: boolean }>>().mockResolvedValue({ success: true }));
const startTyping = vi.hoisted(() => vi.fn(async () => undefined));
const stopTyping = vi.hoisted(() => vi.fn(async () => undefined));

const channelManager = vi.hoisted(() => ({
  getAccount: vi.fn(() => ({ id: 'account-1', name: 'Telegram', type: 'telegram', config: {} })),
  getResponseCallback: vi.fn(() => ({ sendText, startTyping, stopTyping })),
  sendErrorResponse: vi.fn(async () => ({ success: true })),
  loadAccounts: vi.fn(async () => {}),
  getAccounts: vi.fn(() => [{ type: 'telegram' }]),
  setMessageHandler: vi.fn<(handler: (accountId: string, message: ChannelMessage) => Promise<void>) => void>(),
  connectAllEnabled: vi.fn(async () => {}),
  disconnectAll: vi.fn(async () => {}),
}));

const configService = vi.hoisted(() => ({
  getSettings: vi.fn(() => ({ model: {}, ui: { language: state.language } })),
}));

function makeOrchestrator() {
  const messages: Array<{ role: string; content: string }> = [];
  return {
    getMessages: () => [...messages],
    sendMessage: vi.fn(async () => {
      if (state.behavior === 'failure') throw new Error(state.upstreamError);
      messages.push({ role: 'assistant', content: ' \n\t ' });
    }),
    isProcessing: () => false,
    setWorkingDirectory: vi.fn(),
    getWorkingDirectory: () => '/tmp/channel-fallback-test',
  };
}

function message(id: string): ChannelMessage {
  return {
    id,
    channelId: 'telegram-1',
    sender: { id: 'sender-1', name: 'Tester' },
    context: { chatId: 'chat-1', chatType: 'p2p' },
    content: 'Give me a one-line checklist.',
    timestamp: 1,
    ingressAuth: 'paired',
  };
}

function sentTexts(): string[] {
  return sendText.mock.calls.map(([text]) => text);
}

describe('channel fallback replies through the installed ChannelManager callback', () => {
  const bridges: ChannelAgentBridge[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    state.language = 'zh';
    state.behavior = 'whitespace';
    state.upstreamError = '';
    state.orchestrator = makeOrchestrator();
    sendText.mockClear().mockResolvedValue({ success: true });
    startTyping.mockClear();
    stopTyping.mockClear();
    channelManager.setMessageHandler.mockClear();
    sessionManager.createSession.mockReset();
    sessionManager.createSession.mockImplementation(async () => ({ id: `session-${sessionManager.createSession.mock.calls.length}` }));
    sessionManager.getSession.mockReset();
    sessionManager.getSession.mockImplementation(async (sessionId: string) => ({ id: sessionId, messages: [] }));
  });

  afterEach(async () => {
    for (const bridge of bridges.splice(0)) await bridge.shutdown();
    vi.useRealTimers();
  });

  async function driveInstalledCallback(id: string): Promise<void> {
    const bridge = new ChannelAgentBridge({ configService, bindingStore: new Map() } as never);
    bridges.push(bridge);
    await bridge.initialize();
    const handleMessage = channelManager.setMessageHandler.mock.lastCall?.[0];
    if (!handleMessage) throw new Error('ChannelAgentBridge did not install a ChannelManager message handler');
    await handleMessage('account-1', message(id));
    await vi.runOnlyPendingTimersAsync();
    await vi.waitFor(() => expect(sendText).toHaveBeenCalledTimes(2));
  }

  describe.each([
    {
      language: 'zh' as const,
      emptyBody: '处理完成，但没有生成响应。',
      failureBody: '处理失败。请求超时。\n请稍后重试；完整错误已保留在本机诊断日志中。',
      failureError: 'upstream provider timeout after 30000ms',
    },
    {
      language: 'en' as const,
      emptyBody: 'Done, but no response was generated.',
      failureBody: 'Processing failed. The request timed out.\nPlease try again later. The full error is preserved in the local diagnostic log.',
      failureError: '您的模型服务超时：UPSTREAM_SECRET_MARKER at INTERNAL_PATH_MARKER',
    },
  ])('ui language $language', ({ language, emptyBody, failureBody, failureError }) => {
    beforeEach(() => {
      state.language = language;
    });

    it('sends the localized no-response fallback for whitespace assistant output', async () => {
      state.behavior = 'whitespace';
      await driveInstalledCallback(`${language}-empty`);

      expect(sentTexts().at(-1)).toBe(emptyBody);
      expect(startTyping).toHaveBeenCalled();
      expect(stopTyping).toHaveBeenCalled();
    });

    it('sends the localized failure fallback with localized reason and retry guidance', async () => {
      state.behavior = 'failure';
      state.upstreamError = failureError;
      await driveInstalledCallback(`${language}-failure`);

      const body = sentTexts().at(-1);
      expect(body).toBe(failureBody);
      if (language === 'en') {
        expect(body).not.toMatch(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u);
        expect(body).not.toContain('您的模型服务超时');
        expect(body).not.toContain('UPSTREAM_SECRET_MARKER');
        expect(body).not.toContain('INTERNAL_PATH_MARKER');
      }
    });
  });
});
