import React from 'react';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, type Mock, vi } from 'vitest';
import { createHttpCodeAgentAPI, createHttpDomainAPI } from '../../../../src/renderer/api/httpTransport';
import { clearFailedSend } from '../../../../src/renderer/stores/failedSendOutbox';
import type { MessageAttachment } from '@shared/contract';
import { useAppStore } from '../../../../src/renderer/stores/appStore';
import { useAuthStore } from '../../../../src/renderer/stores/authStore';
import { useSessionStore } from '../../../../src/renderer/stores/sessionStore';
import { useServerConnectionStore } from '../../../../src/renderer/stores/serverConnectionStore';
import { useTaskStore } from '../../../../src/renderer/stores/taskStore';

vi.mock('react-virtuoso', async () => {
  const ReactModule = await import('react');
  return {
    Virtuoso: ReactModule.forwardRef(function VirtuosoStub(props: {
      data?: unknown[];
      firstItemIndex?: number;
      itemContent?: (index: number, item: unknown) => React.ReactNode;
    }, ref) {
      ReactModule.useImperativeHandle(ref, () => ({ scrollToIndex() {}, autoscrollToBottom() {} }));
      return (
        <div>
          {(props.data ?? []).map((item, index) => (
            <React.Fragment key={index}>
              {props.itemContent?.((props.firstItemIndex ?? 0) + index, item)}
            </React.Fragment>
          ))}
        </div>
      );
    }),
  };
});

class MockEventSource {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  close = vi.fn();
  addEventListener = vi.fn();
  removeEventListener = vi.fn();
  constructor(_url: string) {}
}

const initialApp = useAppStore.getState();
const initialAuth = useAuthStore.getState();
const initialSession = useSessionStore.getState();
const initialServer = useServerConnectionStore.getState();
const initialTask = useTaskStore.getState();

type TransportMode = 'online' | 'offline' | 'settings-offline' | 'signed-out-unconfigured' | 'cloud-managed' | 'run-500';
type RunPayload = { prompt?: string; clientMessageId?: string; sessionId?: string; attachments?: MessageAttachment[] };

export const transport: {
  mode: TransportMode;
  runPayloads: RunPayload[];
  attachmentMissing: boolean;
  preflightOfflineRemaining: number;
  uploadedFileSize: number;
  fetchMock: Mock<typeof fetch>;
} = {
  mode: 'online',
  runPayloads: [],
  attachmentMissing: false,
  preflightOfflineRemaining: 0,
  uploadedFileSize: 5,
  fetchMock: vi.fn<typeof fetch>(),
};

function jsonOk(data: unknown): Response {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function installHttpTransport() {
  window.codeAgentAPI = createHttpCodeAgentAPI('http://localhost:8180');
  window.domainAPI = createHttpDomainAPI('http://localhost:8180');
  window.codeAgentDomainAPI = window.domainAPI;
}

export function typeIntoComposer(text: string): HTMLElement {
  const editor = screen.getByTestId('chat-composer-textarea');
  act(() => {
    editor.textContent = text;
    fireEvent.input(editor);
  });
  return editor;
}

export function seedBlankProjectSession(sessionId: string) {
  useSessionStore.setState({
    currentSessionId: sessionId,
    messages: [],
    isLoading: false,
    isHydratingSession: false,
    sessions: [{
      id: sessionId,
      title: '新对话',
      projectId: 'proj-1',
      messageCount: 0,
      turnCount: 0,
      createdAt: 1,
      updatedAt: 1,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
    }],
  });
  useTaskStore.setState({ sessionStates: { [sessionId]: { status: 'idle' } } });
}

export function seedExistingSession(sessionId: string) {
  useSessionStore.setState({
    currentSessionId: sessionId,
    messages: [
      { id: 'u-prev', role: 'user', content: '上一轮问题', timestamp: 10 },
      { id: 'a-prev', role: 'assistant', content: '上一轮回复', timestamp: 20 },
    ],
    isLoading: false,
    isHydratingSession: false,
    sessions: [{
      id: sessionId,
      title: '已有会话',
      projectId: 'proj-1',
      messageCount: 2,
      turnCount: 1,
      createdAt: 1,
      updatedAt: 20,
      modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
    }],
  });
  useTaskStore.setState({ sessionStates: { [sessionId]: { status: 'idle' } } });
}

export function registerOfflineSendHarness({ healthReachable = false } = {}): void {
  beforeEach(() => {
    transport.mode = 'online';
    transport.runPayloads = [];
    transport.attachmentMissing = false;
    transport.preflightOfflineRemaining = 0;
    transport.uploadedFileSize = 5;
    vi.stubGlobal('EventSource', MockEventSource);
    transport.fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (healthReachable && url.endsWith('/api/health')) return jsonOk({});
      if (transport.mode === 'offline') {
        throw new TypeError('Failed to fetch');
      }
      if (url.endsWith('/api/upload/temp')) {
        if (init?.body instanceof FormData) {
          const uploaded = init.body.get('file');
          if (uploaded instanceof File) transport.uploadedFileSize = uploaded.size;
        }
        return jsonOk({ path: '/uploads/notes.txt' });
      }
      if (url.includes('/api/domain/workspace/getFileMetadata')) {
        if (transport.preflightOfflineRemaining > 0) {
          transport.preflightOfflineRemaining -= 1;
          throw new TypeError('Failed to fetch');
        }
        return transport.attachmentMissing
          ? new Response(JSON.stringify({ error: 'ENOENT' }), { status: 404 })
          : jsonOk({ size: transport.uploadedFileSize });
      }
      if (url.includes('/api/domain/settings/get')) {
        if (transport.preflightOfflineRemaining > 0) {
          transport.preflightOfflineRemaining -= 1;
          throw new TypeError('Failed to fetch');
        }
        if (transport.mode === 'settings-offline') throw new TypeError('Failed to fetch');
        if (transport.mode === 'signed-out-unconfigured') return jsonOk({ models: { providers: {} } });
        if (transport.mode === 'cloud-managed') {
          return jsonOk({
            models: {
              default: 'custom-team-model',
              providers: { 'custom-team-model': { enabled: true, managedByCloud: true, apiKeyConfigured: true } },
            },
          });
        }
        return jsonOk({
          models: {
            default: 'xiaomi',
            providers: {
              xiaomi: { apiKey: 'test-key', enabled: true, model: 'mimo-v2.6-flash' },
            },
          },
        });
      }
      if (url.includes('/api/domain/session/create')) {
        return jsonOk({
          id: 'sess-created-1',
          title: '项目对话',
          projectId: 'proj-space-1',
          createdAt: 1,
          updatedAt: 1,
          modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
        });
      }
      if (url.includes('/api/domain/session/load')) {
        return jsonOk({
          id: 'sess-created-1',
          title: '项目对话',
          messages: [],
          todos: [],
          createdAt: 1,
          updatedAt: 1,
          modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' },
        });
      }
      if (url.includes('/api/domain/queuedInput/list') || /list/i.test(url)) {
        return jsonOk([]);
      }
      if (url.includes('/api/run')) {
        if (init?.body && typeof init.body === 'string') {
          transport.runPayloads.push(JSON.parse(init.body) as RunPayload);
        }
        if (transport.mode === 'run-500') {
          return new Response(JSON.stringify({ error: 'Internal failure' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response('data: {"type":"agent_complete","data":{}}\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      if (/browser/i.test(url)) {
        return jsonOk({ running: false, sessionId: null });
      }
      if (/rewind/i.test(url)) {
        return jsonOk({ openRewindIds: [] });
      }
      return jsonOk(null);
    });
    vi.stubGlobal('fetch', transport.fetchMock);
    localStorage.clear();
    sessionStorage.clear();
    useAppStore.setState({ ...initialApp, language: 'zh', isProcessing: false, processingSessionIds: new Set(), showSettings: false }, true);
    useAuthStore.setState({ ...initialAuth, isAuthenticated: false, showAuthModal: false }, true);
    useSessionStore.setState({ ...initialSession, sessions: [], currentSessionId: null, messages: [], isLoading: false, isHydratingSession: false }, true);
    useServerConnectionStore.setState({ ...initialServer, status: 'ok', eventStreamRevision: 1 }, true);
    useTaskStore.setState({ ...initialTask, sessionStates: {} }, true);
    installHttpTransport();
  });

  afterEach(() => {
    cleanup();
    clearFailedSend('sess-new-project');
    clearFailedSend('sess-existing');
    clearFailedSend('sess-reconcile');
    clearFailedSend('sess-fail-b');
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });
}
