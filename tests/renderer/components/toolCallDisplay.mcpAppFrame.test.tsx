// @vitest-environment jsdom
// ============================================================================
// N-CONNECTOR-APP-CARDS-VIEW 验收④：连接器自带界面（MCP Apps）在工具步骤里的渲染。
// 生产入口 ToolCallDisplay：工具结果 metadata.mcpApp → readAppResource → 外层沙箱 iframe → 握手。
// - initialized 之前文字结果照常显示；之后界面卡接替，先发 tool-input 再发 tool-result
// - size-changed 夹到上限；其余请求一律 -32601；非 iframe 来源的消息不认
// - 握手超时 / 读取错误码 / 非 mcp-app 类型：都留在文字结果，不出框
// ============================================================================
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '../../../src/shared/contract';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import { MCP_APP_FRAME_MAX_HEIGHT_PX, MCP_TIMEOUTS } from '../../../src/shared/constants';

const ipc = vi.hoisted(() => ({ invokeDomain: vi.fn() }));

vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  const ipcService = { ...actual.ipcService, invokeDomain: ipc.invokeDomain };
  return { ...actual, ipcService, default: ipcService };
});

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (value: { currentSessionId: string }) => unknown) =>
    selector({ currentSessionId: 'session-1' }),
}));

import { ToolCallDisplay } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay';
import { DomainInvokeError } from '../../../src/renderer/services/ipcService';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';

const SANDBOX_ORIGIN = 'http://127.0.0.1:47123';
const SANDBOX_URL = `${SANDBOX_ORIGIN}/mcp-app-sandbox.html`;
const TIME = '2026-11-29T08:30:00.000Z';
const APP_HTML = '<!doctype html><main>clock</main>';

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

beforeEach(() => {
  ipc.invokeDomain.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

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
        hostCapabilities: {},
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

    // 第一刀不代理界面发起的请求：tools/call、ui/open-link、ui/message、ping 一律 -32601
    for (const [id, method] of [[2, 'tools/call'], [3, 'ui/open-link'], [4, 'ui/message'], [5, 'ping']] as const) {
      fromSandbox(frame, { jsonrpc: '2.0', id, method, params: {} });
      expect(sent.at(-1)).toEqual({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    }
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
