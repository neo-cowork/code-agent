// @vitest-environment jsdom
// ============================================================================
// N-CONNECTOR-APP-CARDS-VIEW 验收④：连接器自带界面（MCP Apps）在工具步骤里的渲染。
// 生产入口 ToolCallDisplay：工具结果 metadata.mcpApp → readAppResource → 外层沙箱 iframe → 握手。
// - initialized 之前文字结果照常显示；之后界面卡接替，先发 tool-input 再发 tool-result
// - size-changed 夹到上限；未支持的请求返回 -32601；非 iframe 来源的消息不认
// - 握手超时 / 读取错误码 / 非 mcp-app 类型：都留在文字结果，不出框
// ============================================================================
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '../../../src/shared/contract';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import type { QueuedInput, QueuedInputSettledEvent } from '../../../src/shared/contract/queuedInput';
import { MCP_APP_FRAME_MAX_HEIGHT_PX, MCP_TIMEOUTS } from '../../../src/shared/constants';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';

const ipc = vi.hoisted(() => ({ invokeDomain: vi.fn() }));

vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  const ipcService = { ...actual.ipcService, invokeDomain: ipc.invokeDomain };
  return { ...actual, ipcService, default: ipcService };
});

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(
    (selector: (value: { currentSessionId: string }) => unknown) => selector({ currentSessionId: 'session-1' }),
    { getState: () => ({ currentSessionId: 'session-1', runningSessionIds: new Set<string>() }) },
  ),
}));

import { McpAppConversationProvider } from '../../../src/renderer/components/features/chat/McpAppConversation';
import { QueuedInputTray } from '../../../src/renderer/components/features/chat/ChatInput/QueuedInputTray';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import * as platform from '../../../src/renderer/utils/platform';
import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';
import { DomainInvokeError, invokeDomain } from '../../../src/renderer/services/ipcService';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';

const SANDBOX_ORIGIN = 'http://127.0.0.1:47123';
const SANDBOX_URL = `${SANDBOX_ORIGIN}/mcp-app-sandbox.html`;
const TIME = '2026-11-29T08:30:00.000Z';
const APP_HTML = '<!doctype html><main>clock</main>';
const VIEW_MESSAGE = {
  jsonrpc: '2.0', id: 'send', method: 'ui/message', params: {
    role: 'user', content: [{ type: 'text', text: 'Please explain the displayed time.' }],
  },
};

function appToolCall(overrides: Partial<ToolCall> = {}): ToolCall {
  return {
    id: 'call-clock',
    name: 'mcp__clock__get-time',
    arguments: { city: 'Shanghai' },
    result: {
      toolCallId: 'call-clock',
      success: true,
      output: TIME,
      metadata: {
        mcpApp: { serverName: 'clock', resourceUri: 'ui://get-time/mcp-app.html' },
        mcpStructuredContent: { time: TIME },
      },
    },
    ...overrides,
  };
}

function renderCall(toolCall: ToolCall) {
  return render(<ToolCallDisplay toolCall={toolCall} index={0} total={1} />);
}

function textResultVisible(): boolean {
  return (screen.getByTestId('tool-call-row-mcp__clock__get-time').textContent ?? '').includes(TIME);
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function frameElement(): HTMLIFrameElement {
  return screen.getByTestId('mcp-app-frame').querySelector('iframe') as HTMLIFrameElement;
}

function fromSandbox(frame: HTMLIFrameElement, data: unknown, overrides: Partial<MessageEventInit> = {}) {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', {
      data,
      origin: SANDBOX_ORIGIN,
      source: frame.contentWindow,
      ...overrides,
    }));
  });
}

async function mountActionFrame(send = vi.fn().mockResolvedValue(true), sibling?: React.ReactNode) {
  render(
    <McpAppConversationProvider sessionId="session-1" buildEnvelope={(content) => ({ content })} send={send}>
      <ToolCallDisplay toolCall={appToolCall()} index={0} total={1} />
    </McpAppConversationProvider>,
  );
  if (sibling) render(sibling);
  await flush();
  const frame = frameElement();
  const post = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => undefined);
  fromSandbox(frame, { jsonrpc: '2.0', id: 1, method: 'ui/initialize' });
  fromSandbox(frame, { jsonrpc: '2.0', method: 'ui/notifications/initialized' });
  return { frame, post };
}

beforeEach(() => {
  ipc.invokeDomain.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function markTurnActive() {
  const prior = useAppStore.getState().processingSessionIds;
  act(() => useAppStore.setState({ processingSessionIds: new Set([...prior, 'session-1']) }));
  return () => act(() => useAppStore.setState({ processingSessionIds: prior }));
}

describe('ToolCallDisplay · MCP app frame', () => {
  it('keeps the text result until initialized, then sends tool-input before tool-result and takes over', async () => {
    ipc.invokeDomain.mockResolvedValue({ html: APP_HTML, sandboxUrl: SANDBOX_URL });
    renderCall(appToolCall());
    await flush();

    expect(ipc.invokeDomain).toHaveBeenCalledWith('domain:mcp', 'readAppResource', {
      serverName: 'clock',
      resourceUri: 'ui://get-time/mcp-app.html',
    });
    const frame = frameElement();
    expect(frame.getAttribute('src')).toBe(SANDBOX_URL);
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin');
    expect(screen.getByTestId('mcp-app-frame').getAttribute('data-state')).toBe('loading');
    expect(textResultVisible()).toBe(true);

    const sent: unknown[] = [];
    const targets: string[] = [];
    vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(((message: unknown, targetOrigin: string) => {
      sent.push(message);
      targets.push(targetOrigin);
    }) as typeof window.postMessage);

    fromSandbox(frame, { jsonrpc: '2.0', method: 'ui/notifications/sandbox-proxy-ready', params: {} });
    expect(sent.at(-1)).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/sandbox-resource-ready',
      params: { html: APP_HTML, title: frame.getAttribute('title') },
    });
    expect(frame.getAttribute('title')).toMatch(/^(连接器界面|Connector view)$/);

    fromSandbox(frame, { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: { protocolVersion: '2026-01-26', appInfo: { name: 'clock', version: '1' }, appCapabilities: {} } });
    expect(sent.at(-1)).toMatchObject({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2026-01-26',
        hostInfo: { name: 'agent-neo' },
        hostCapabilities: { openLinks: {}, serverTools: {} },
        hostContext: { theme: expect.stringMatching(/^(light|dark)$/), displayMode: 'inline' },
      },
    });

    // 不是这个 iframe 发来的 initialized 不算数（同源页面、别的窗口伪造）
    fromSandbox(frame, { jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, { source: window });
    fromSandbox(frame, { jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, { origin: 'http://localhost:8180' });
    expect(screen.getByTestId('mcp-app-frame').getAttribute('data-state')).toBe('loading');
    expect(sent.map((message) => (message as { method?: string }).method)).not.toContain('ui/notifications/tool-result');
    expect(textResultVisible()).toBe(true);

    fromSandbox(frame, { jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
    const methods = sent.map((message) => (message as { method?: string }).method);
    expect(methods.slice(-2)).toEqual(['ui/notifications/tool-input', 'ui/notifications/tool-result']);
    expect(sent.at(-2)).toEqual({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: { city: 'Shanghai' } } });
    expect(sent.at(-1)).toEqual({
      jsonrpc: '2.0',
      method: 'ui/notifications/tool-result',
      params: { content: [{ type: 'text', text: TIME }], structuredContent: { time: TIME }, isError: false },
    });
    expect(new Set(targets)).toEqual(new Set([SANDBOX_ORIGIN]));
    expect(screen.getByTestId('mcp-app-frame').getAttribute('data-state')).toBe('ready');
    expect(textResultVisible()).toBe(false);

    fromSandbox(frame, { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { width: 400, height: 220 } });
    expect(frame.style.height).toBe('220px');
    fromSandbox(frame, { jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: 99_999 } });
    expect(frame.style.height).toBe(`${MCP_APP_FRAME_MAX_HEIGHT_PX}px`);

    fromSandbox(frame, { jsonrpc: '2.0', id: 5, method: 'ping', params: {} });
    await flush();
    expect(sent.at(-1)).toEqual({ jsonrpc: '2.0', id: 5, error: { code: -32601, message: 'Method not found' } });
  });

  it('calls the bound server tool with the bare name and returns its result to the initialized frame', async () => {
    const result = {
      content: [{ type: 'text', text: TIME }],
      structuredContent: { time: TIME },
      isError: false,
    };
    ipc.invokeDomain.mockResolvedValueOnce({ html: APP_HTML, sandboxUrl: SANDBOX_URL }).mockResolvedValueOnce(result);
    const { frame, post } = await mountActionFrame();
    const request = { jsonrpc: '2.0', id: 'refresh', method: 'tools/call', params: {
      serverName: 'another-server', sessionId: 'another-session', name: 'get-time', arguments: { city: 'Shanghai' },
    } };
    fromSandbox(frame, request, { source: window });
    expect(ipc.invokeDomain).toHaveBeenCalledTimes(1);
    fromSandbox(frame, request);
    await flush();
    expect(ipc.invokeDomain).toHaveBeenCalledWith('domain:mcp', 'callAppTool', {
      sessionId: 'session-1', serverName: 'clock', toolName: 'get-time', arguments: { city: 'Shanghai' },
      callId: expect.any(String),
    });
    expect(post).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 'refresh', result }, SANDBOX_ORIGIN);

    ipc.invokeDomain.mockRejectedValueOnce(new Error('HOST_REASON'));
    fromSandbox(frame, { ...request, id: 'denied' });
    await flush();
    expect(post).toHaveBeenLastCalledWith({
      jsonrpc: '2.0', id: 'denied', error: { code: -32000, message: 'Tool call failed' },
    }, SANDBOX_ORIGIN);
  });

  it('aborts an in-flight tool call when the view cancels and drops the late result', async () => {
    let resolveCall: (value: unknown) => void = () => undefined;
    const pending = new Promise((resolve) => { resolveCall = resolve; });
    ipc.invokeDomain.mockImplementation((_domain: string, action: string) => {
      if (action === 'readAppResource') return Promise.resolve({ html: APP_HTML, sandboxUrl: SANDBOX_URL });
      if (action === 'cancelAppTool') return Promise.resolve({ cancelled: true });
      if (action === 'callAppTool') return pending;
      return Promise.reject(new Error(action));
    });
    const { frame, post } = await mountActionFrame();
    fromSandbox(frame, {
      jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get-time', arguments: {} },
    });
    await flush();
    const call = ipc.invokeDomain.mock.calls.find((entry) => entry[1] === 'callAppTool');
    const callId = (call?.[2] as { callId?: string } | undefined)?.callId;
    expect(callId).toEqual(expect.any(String));
    fromSandbox(frame, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } });
    await flush();
    expect(ipc.invokeDomain).toHaveBeenCalledWith('domain:mcp', 'cancelAppTool', {
      sessionId: 'session-1', serverName: 'clock', callId,
    });
    resolveCall({ content: [{ type: 'text', text: TIME }], structuredContent: { time: TIME }, isError: false });
    await flush();
    expect(post.mock.calls.map((entry) => entry[0])).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 7 }),
    ]));
  });

  it('sends text directly as a sourced message while the turn is idle', async () => {
    ipc.invokeDomain.mockResolvedValueOnce({ html: APP_HTML, sandboxUrl: SANDBOX_URL });
    const send = vi.fn().mockResolvedValue(true);
    const { frame, post } = await mountActionFrame(send);
    fromSandbox(frame, VIEW_MESSAGE);
    await flush();
    expect(send).toHaveBeenCalledExactlyOnceWith({
      content: 'Please explain the displayed time.',
      sessionId: 'session-1',
      context: { mcpAppSource: 'clock', memoryTainted: true },
    });
    expect(post).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 'send', result: {} }, SANDBOX_ORIGIN);
    expect(ipc.invokeDomain).toHaveBeenCalledTimes(1); // readAppResource only
  });

  it('acknowledges and enqueues a sourced view message during an active turn', async () => {
    const items: QueuedInput[] = [];
    let finishEnqueue!: () => void;
    let finishSecond!: () => void;
    const secondAck = new Promise<void>((resolve) => { finishSecond = resolve; });
    const firstAck = new Promise<void>((resolve) => { finishEnqueue = resolve; });
    let settle!: (event: QueuedInputSettledEvent) => void;
    vi.stubGlobal('codeAgentAPI', {
      on(channel: string, handler: typeof settle) {
        if (channel === IPC_CHANNELS.QUEUED_INPUT_SETTLED) settle = handler;
        return vi.fn();
      },
    });
    let releaseList!: () => void;
    const slowList = new Promise<void>((resolve) => { releaseList = resolve; });
    // Exercise the real IPC read deduplication, including host-only queue transitions.
    ipc.invokeDomain.mockImplementation(invokeDomain);
    vi.stubGlobal('codeAgentDomainAPI', { invoke: vi.fn(async (_domain, action, payload) => {
      if (action === 'readAppResource') return { success: true, data: { html: APP_HTML, sandboxUrl: SANDBOX_URL } };
      if (action === 'list') {
        const data = items.map(item => ({ ...item }));
        if (data[0]?.status === 'sending') await slowList;
        return { success: true, data };
      }
      if (action !== 'enqueue') throw new Error(action);
      await (items.length ? secondAck : firstAck);
      const row: QueuedInput = {
        ...payload, status: 'queued', retryCount: 0, position: items.length,
        pausedReason: null, createdAt: 1, updatedAt: 1,
      };
      items.push(row);
      return { success: true, data: row };
    }) });
    const send = vi.fn();
    const { frame, post } = await mountActionFrame(
      send,
      <QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />,
    );
    const restoreTurn = markTurnActive();
    try {
      fromSandbox(frame, VIEW_MESSAGE);
      await flush();
      expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'send' }), SANDBOX_ORIGIN);
      fromSandbox(frame, {
        ...VIEW_MESSAGE, id: 'second',
        params: { role: 'user', content: [{ type: 'text', text: 'And in UTC?' }] },
      });
      await flush();
      expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'second' }), SANDBOX_ORIGIN);
      const enqueues = ipc.invokeDomain.mock.calls.filter(([domain, action]) =>
        domain === IPC_DOMAINS.QUEUED_INPUT && action === 'enqueue');
      expect(enqueues).toHaveLength(1);
      expect(enqueues[0][2]).toEqual({
        id: expect.any(String),
        sessionId: 'session-1',
        envelope: {
          content: 'Please explain the displayed time.',
          sessionId: 'session-1',
          clientMessageId: enqueues[0][2].id,
          context: { mcpAppSource: 'clock', memoryTainted: true },
        },
      });
      finishEnqueue();
      await flush();
      expect(post).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 'send', result: {} }, SANDBOX_ORIGIN);
      expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ id: 'second' }), SANDBOX_ORIGIN);
      finishSecond();
      await flush();
      expect(post).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 'second', result: {} }, SANDBOX_ORIGIN);
      expect(items.map(item => item.envelope.content)).toEqual(['Please explain the displayed time.', 'And in UTC?']);
      expect(items[0].id).not.toBe(items[1].id);
      for (const item of items) {
        const row = screen.getByTestId(`queued-input-row-${item.id}`);
        expect(within(row).getByText('来自 clock 界面')).toBeTruthy();
        expect(within(row).getByText(item.envelope.content)).toBeTruthy();
      }
      const transition = (item: QueuedInput, status: QueuedInputSettledEvent['status']) => {
        item.status = status;
        settle({ sessionId: item.sessionId, id: item.id, status });
      };
      // The first release still sees the second row queued. Deliver that list last.
      transition(items[0], 'sending');
      transition(items[0], 'consumed');
      transition(items[1], 'sending');
      transition(items[1], 'consumed');
      await flush();
      expect(screen.queryByTestId('queued-input-tray')).toBeNull();
      releaseList();
      await flush();
      expect(screen.queryByTestId('queued-input-tray')).toBeNull();
      expect(send).not.toHaveBeenCalled();
    } finally {
      restoreTurn();
    }
  });

  it('refreshes the real queue tray after a view enqueue without composer input', async () => {
    const items: QueuedInput[] = [];
    ipc.invokeDomain.mockImplementation(async (_domain, action, payload) => {
      if (action === 'readAppResource') return { html: APP_HTML, sandboxUrl: SANDBOX_URL };
      if (action === 'list') return [...items];
      if (action === 'enqueue') {
        const row: QueuedInput = {
          ...payload, status: 'queued', retryCount: 0, position: 0,
          pausedReason: null, createdAt: 1, updatedAt: 1,
        };
        items.push(row);
        return row;
      }
      throw new Error(action);
    });
    const { frame, post } = await mountActionFrame(
      vi.fn(),
      <QueuedInputTray sessionId="session-1" revision={0} editingId={null} onEdit={vi.fn()} />,
    );
    expect(screen.queryByTestId('queued-input-tray')).toBeNull();
    const restoreTurn = markTurnActive();
    try {
      fromSandbox(frame, VIEW_MESSAGE);
      const tray = await screen.findByTestId('queued-input-tray');
      const row = within(tray).getByTestId(`queued-input-row-${items[0].id}`);
      expect(post).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 'send', result: {} }, SANDBOX_ORIGIN);
      expect(within(row).getByText('来自 clock 界面')).toBeTruthy();
      expect(within(row).getByText('Please explain the displayed time.')).toBeTruthy();
      expect(ipc.invokeDomain.mock.calls.filter(([domain, action]) =>
        domain === IPC_DOMAINS.QUEUED_INPUT && action === 'list')).toHaveLength(2);
    } finally {
      restoreTurn();
    }
  });

  it('refuses non-http links and opens valid web links with no opener or referrer', async () => {
    ipc.invokeDomain.mockResolvedValueOnce({ html: APP_HTML, sandboxUrl: SANDBOX_URL });
    const external = vi.spyOn(platform, 'openExternalLink').mockReturnValue(false);
    vi.spyOn(platform, 'isWebMode').mockReturnValue(true);
    const popup = vi.spyOn(window, 'open').mockReturnValue(null);
    const { frame, post } = await mountActionFrame();
    for (const url of ['javascript:void(0)', 'file:///fixture.html']) {
      fromSandbox(frame, { jsonrpc: '2.0', id: url, method: 'ui/open-link', params: { url } });
      await flush();
      expect(post).toHaveBeenLastCalledWith({
        jsonrpc: '2.0', id: url, error: { code: -32000, message: 'Invalid URL' },
      }, SANDBOX_ORIGIN);
    }
    expect(external).not.toHaveBeenCalled();
    expect(popup).not.toHaveBeenCalled();
    const url = 'https://example.com/help';
    fromSandbox(frame, { jsonrpc: '2.0', id: 'link', method: 'ui/open-link', params: { url } });
    await flush();
    expect(external).toHaveBeenCalledExactlyOnceWith(url);
    expect(popup).toHaveBeenCalledExactlyOnceWith(url, '_blank', 'noopener,noreferrer');
    expect(post).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 'link', result: {} }, SANDBOX_ORIGIN);

    external.mockReturnValueOnce(true);
    fromSandbox(frame, { jsonrpc: '2.0', id: 'desktop-link', method: 'ui/open-link', params: { url } });
    await flush();
    expect(external).toHaveBeenCalledTimes(2);
    expect(popup).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenLastCalledWith({ jsonrpc: '2.0', id: 'desktop-link', result: {} }, SANDBOX_ORIGIN);
  });

  it('stays on the text result when the handshake does not finish in time', async () => {
    vi.useFakeTimers();
    ipc.invokeDomain.mockResolvedValue({ html: APP_HTML, sandboxUrl: SANDBOX_URL });
    renderCall(appToolCall());
    await flush();
    expect(screen.getByTestId('mcp-app-frame').getAttribute('data-state')).toBe('loading');

    act(() => {
      vi.advanceTimersByTime(MCP_TIMEOUTS.APP_HANDSHAKE + 1);
    });

    expect(screen.queryByTestId('mcp-app-frame')).toBeNull();
    expect(textResultVisible()).toBe(true);
  });

  it.each(['MCP_APP_SERVER_UNAVAILABLE', 'MCP_APP_READ_FAILED', 'MCP_APP_UNSUPPORTED_CONTENT'])(
    'stays on the text result when readAppResource answers %s (offline server / non mcp-app mimeType)',
    async (code) => {
      ipc.invokeDomain.mockRejectedValue(new DomainInvokeError(code, code));
      renderCall(appToolCall());
      await flush();

      expect(screen.queryByTestId('mcp-app-frame')).toBeNull();
      expect(textResultVisible()).toBe(true);
    },
  );

  it('does not touch tools without a UI link or failed results', async () => {
    renderCall(appToolCall({ result: { toolCallId: 'call-clock', success: true, output: TIME } }));
    cleanup();
    renderCall(appToolCall({
      result: {
        toolCallId: 'call-clock',
        success: false,
        error: 'boom',
        metadata: { mcpApp: { serverName: 'clock', resourceUri: 'ui://get-time/mcp-app.html' } },
      },
    }));
    await flush();

    expect(ipc.invokeDomain).not.toHaveBeenCalled();
    expect(screen.queryByTestId('mcp-app-frame')).toBeNull();
  });
});

describe('ToolStepGroup · MCP app frame stays visible while the step group is collapsed', () => {
  function projectToolNodes(toolCalls: ToolCall[]) {
    const messages: Message[] = [
      { id: 'u-1', role: 'user', content: '帮我看一下这台服务器现在几点', timestamp: 100 },
      {
        id: 'a-1',
        role: 'assistant',
        content: '',
        timestamp: 150,
        toolCalls,
        contentParts: toolCalls.map((toolCall) => ({ type: 'tool_call' as const, toolCallId: toolCall.id })),
      },
      { id: 'a-2', role: 'assistant', content: '服务器时间是 08:30。', timestamp: 250, contentParts: [{ type: 'text', text: '服务器时间是 08:30。' }] },
    ];
    const turns = projectTurns(messages, 'session-1', false, []).turns;
    return turns[turns.length - 1].nodes.filter((node) => node.type === 'tool_call' && node.toolCall);
  }

  it('mounts one frame at group level when collapsed and exactly one inside the step when expanded', async () => {
    ipc.invokeDomain.mockResolvedValue({ html: APP_HTML, sandboxUrl: SANDBOX_URL });
    const readOk: ToolCall = {
      id: 'call-read',
      name: 'Read',
      arguments: { file_path: '/tmp/notes.md' },
      result: { toolCallId: 'call-read', success: true, output: '# notes' },
    };
    const view = render(<ToolStepGroup nodes={projectToolNodes([readOk, appToolCall()])} sessionId="session-1" />);
    await flush();

    expect(view.container.querySelectorAll('[data-testid="mcp-app-frame"]')).toHaveLength(1);
    expect(view.container.querySelector('[data-testid="tool-call-row-mcp__clock__get-time"]')).toBeNull();

    fireEvent.click(screen.getByTestId('tool-group-head-label'));
    await flush();

    expect(view.container.querySelector('[data-testid="tool-call-row-mcp__clock__get-time"]')).not.toBeNull();
    expect(view.container.querySelectorAll('[data-testid="mcp-app-frame"]')).toHaveLength(1);
  });
});

describe('TurnCard · MCP app frame when the whole turn is folded', () => {
  it('anchors the frame after the final answer while the step trail is folded', async () => {
    ipc.invokeDomain.mockResolvedValue({ html: APP_HTML, sandboxUrl: SANDBOX_URL });
    const { TurnCard } = await import('../../../src/renderer/components/features/chat/TurnCard');
    const turn: TraceTurn = {
      turnNumber: 1,
      turnId: 'turn-1',
      status: 'completed',
      startTime: 1,
      endTime: 10,
      nodes: [
        { id: 'user', type: 'user', content: '帮我看一下这台服务器现在几点', timestamp: 1 },
        ...[2, 3].map((timestamp) => ({
          id: `tool-search-${timestamp}`,
          type: 'tool_call' as const,
          content: '',
          timestamp,
          toolCall: { id: `call-search-${timestamp}`, name: 'Read', args: { file_path: `/tmp/notes-${timestamp}.md` }, success: true, result: 'notes' },
        })),
        {
          id: 'tool-clock',
          type: 'tool_call',
          content: '',
          timestamp: 4,
          toolCall: {
            id: 'call-clock',
            name: 'mcp__clock__get-time',
            args: {},
            success: true,
            result: TIME,
            metadata: { mcpApp: { serverName: 'clock', resourceUri: 'ui://get-time/mcp-app.html' } },
          },
        },
        { id: 'final', type: 'assistant_text', content: '服务器时间是 08:30。', timestamp: 9 },
      ],
    };

    const view = render(<TurnCard turn={turn} />);
    await flush();

    // 整轮折叠：步骤组（「调用了 …」）整个不渲染，界面卡仍在
    expect(view.container.querySelector('[data-testid="tool-group-head-label"]'), 'step trail is folded away').toBeNull();
    expect(view.container.querySelector('[data-testid="tool-call-row-mcp__clock__get-time"]')).toBeNull();
    const frames = view.container.querySelectorAll('[data-testid="mcp-app-frame"]');
    expect(frames).toHaveLength(1);
    const finalText = screen.getByText('服务器时间是 08:30。');
    expect(finalText.compareDocumentPosition(frames[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
