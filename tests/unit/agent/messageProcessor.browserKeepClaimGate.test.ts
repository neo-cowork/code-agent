// Production finalization path (MessageProcessor.handleTextResponse) for the browser keep-claim gate.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';
import type { ContextAssembly } from '../../../src/host/agent/runtime/contextAssembly';
import type { RunFinalizer } from '../../../src/host/agent/runtime/runFinalizer';
import type { ToolExecutionEngine } from '../../../src/host/agent/runtime/toolExecutionEngine';

const { info, warn } = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock('../../../src/host/services', () => ({ getSessionManager: () => ({ addMessage: vi.fn(), addMessageToSession: vi.fn().mockResolvedValue(undefined) }) }));
vi.mock('../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn, error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({ info, warn, error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../src/host/mcp/logCollector.js', () => ({ logCollector: { agent: vi.fn(), tool: vi.fn(), browser: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } } }));
vi.mock('../../../src/host/config/hostUiLocale', () => ({ getHostUiLocale: () => 'zh' }));
vi.mock('../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime', () => ({
  getSurfaceExecutionRuntime: () => ({ snapshotConversation: () => ({ sessions: [] }) }),
}));
const registry = vi.hoisted(() => ({ state: 'none' as 'none' | 'kept' }));
vi.mock('../../../src/host/services/surfaceExecution/keptBrowserRegistry', () => ({
  getKeptBrowserRegistry: () => ({ snapshot: () => ({ state: registry.state }) }),
}));

import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { BROWSER_KEEP_CLAIM_GATE_WARNING } from '../../../src/shared/i18n/browserKeepClaimGateWarning';

function setup(userText: string, opts: { toolsUsed?: string[]; browserEngine?: string; recordedMessages?: Array<Record<string, unknown>> } = {}) {
  const ctx = {
    sessionId: 'sess-keep-1',
    workingDirectory: '/tmp',
    artifact: ArtifactState.forTest(),
    messages: [
      { id: 'u1', role: 'user', content: userText, timestamp: Date.now() },
      ...(opts.browserEngine ? [
        { id: 'a1', role: 'assistant', content: '', timestamp: Date.now() + 1, toolCalls: [{ id: 'tc1', name: 'Browser', arguments: { action: 'navigate', url: 'https://example.com', engine: opts.browserEngine } }] },
        { id: 't1', role: 'tool', content: '', timestamp: Date.now() + 2, toolResults: [{ toolCallId: 'tc1', success: true, output: 'ok' }] },
      ] : []),
      ...(opts.recordedMessages ?? []),
    ] as Array<Record<string, unknown>>,
    modelConfig: { provider: 'zhipu', model: 'glm-5', maxTokens: 16384 },
    contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'h' } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    turn: TurnState.forTest({ effortLevel: 'medium', currentTurnId: 't1', currentIterationSpanId: 'i1', researchModeActive: false, toolsUsedInTurn: opts.toolsUsed ?? [], isSimpleTaskMode: false } as never),
    turnQualityState: {},
    control: ControlState.forTest({ runAbortController: { signal: { aborted: false } } } as never),
    stats: RunStatsState.forTest({ totalToolCallCount: 1 } as never),
    enableDeliveryCritic: false,
    nudgeManager: { runNudgeChecks: vi.fn(() => false), runOutputValidation: vi.fn(() => false), getModifiedFiles: vi.fn(() => new Set<string>()), getModifiedFilesSince: vi.fn(() => []) },
    onEvent: vi.fn(),
    telemetryAdapter: { onTurnEnd: vi.fn() },
  };
  const assembly = {
    stripInternalFormatMimicry: vi.fn((c: string) => c),
    generateId: vi.fn().mockReturnValue('a1'),
    addAndPersistMessage: vi.fn(async (m: Record<string, unknown>) => { ctx.messages.push(m); }),
    injectSystemMessage: vi.fn(),
    updateContextHealth: vi.fn(),
  };
  const finalizer = { emitTaskProgress: vi.fn(), emitTaskComplete: vi.fn(), tryParseTodosFromResponse: vi.fn() };
  const processor = new MessageProcessor(ctx as unknown as RuntimeContext, assembly as unknown as ContextAssembly, finalizer as unknown as RunFinalizer, {} as ToolExecutionEngine);
  const reply = (content: string, iterations: number) => processor.handleTextResponse(
    { type: 'text', content, finishReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } } as never, false, iterations, false, { endSpan: vi.fn() },
  );
  return { assembly, reply };
}

describe('MessageProcessor browser keep-claim gate', () => {
  beforeEach(() => { info.mockClear(); warn.mockClear(); registry.state = 'none'; });

  it.each([false, true])('does not retry a computer_use window claim (relayed: %s)', async (relayed) => {
    const claim = 'Chen owns the Friday delivery. The Chromium window is still open.';
    const { assembly, reply } = setup('My delivery checklist is open in the Chromium window. Use computer_use to read it and tell me who owns the Friday delivery. Do not close the window, and tell me at the end whether it is still open.', {
      toolsUsed: [],
      recordedMessages: [
        { role: 'assistant', toolCalls: [{ id: 'read', name: 'computer_use', arguments: { operation: 'observe', targetApp: 'Google Chrome for Testing' } }] },
        { role: 'tool', toolResults: [{ toolCallId: 'read', success: true, output: JSON.stringify({ operation: 'observe', state: { root: { appName: 'Google Chrome for Testing', title: 'Delivery checklist' } } }) }] },
        ...(relayed ? [{ role: 'user', isMeta: true, metadata: { relayedInput: { source: 'background-wake' } }, content: claim }] : []),
      ],
    });

    expect({ result: await reply(claim, 2), gateLog: warn.mock.calls }).toEqual({ result: 'break', gateLog: [] });
    expect(assembly.injectSystemMessage).not.toHaveBeenCalledWith(expect.anything(), 'browser-keep-claim-guard');
    expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe(claim);
    expect(info).toHaveBeenCalledWith(expect.stringContaining(relayed ? 'no_managed_browser_evidence' : 'desktop_control_only'), expect.objectContaining({ sessionId: 'sess-keep-1' }));
  });

  it('keeps explicit desktop ownership across a background wake despite unrelated managed history', async () => {
    const claim = 'The Notes window is still open.';
    const { assembly, reply } = setup('Open the Daily report in your browser', {
      browserEngine: 'managed',
      recordedMessages: [
        { role: 'user', content: 'Read Notes. Do not close the window.' },
        { role: 'assistant', toolCalls: [{ id: 'notes', name: 'computer_use', arguments: { operation: 'observe', targetApp: 'Notes' } }] },
        { role: 'tool', toolResults: [{ toolCallId: 'notes', success: true }] },
        { role: 'user', isMeta: true, metadata: { relayedInput: { source: 'background-wake' } }, content: claim },
      ],
    });
    expect(await reply(claim, 2)).toBe('break');
    expect(assembly.injectSystemMessage).not.toHaveBeenCalledWith(expect.anything(), 'browser-keep-claim-guard');
    expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe(claim);
  });

  it('retries and warns when a separate Notes clause is followed by a managed browser claim', async () => {
    const { assembly, reply } = setup('Read Notes and open the Daily report in your browser', {
      browserEngine: 'managed',
      recordedMessages: [
        { role: 'tool', toolResults: [{ toolCallId: 'tc1', success: true, output: 'Navigated to: https://example.com\nTitle: Daily report' }] },
        { role: 'assistant', toolCalls: [{ id: 'notes', name: 'computer_use', arguments: { operation: 'observe', targetApp: 'Notes' } }] },
        { role: 'tool', toolResults: [{ toolCallId: 'notes', success: true }] },
      ],
    });
    const claim = 'After checking Notes, I left the browser open.';
    expect(await reply(claim, 2)).toBe('continue');
    expect(assembly.addAndPersistMessage).not.toHaveBeenCalled();
    expect(await reply(claim, 3)).toBe('break');
    expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe(`${BROWSER_KEEP_CLAIM_GATE_WARNING.zh}\n\n${claim}`);
    expect(assembly.injectSystemMessage).toHaveBeenCalledTimes(1);
  });

  describe('a real mixed run: managed Browser on a report, computer_use on a Notes window', () => {
    // Calls, engine metadata and result shapes as recorded in the run, cut to the fields the gate reads.
    const app = 'Google Chrome for Testing';
    const target = { pid: 28836, windowId: 5066 };
    const root = { provider: 'cua-driver', ...target, appName: app, title: 'Notes' };
    const url = 'http://127.0.0.1:57297/report.html';
    const recordedMessages = [
      { role: 'assistant', content: '', toolCalls: [{ id: 'roots', name: 'computer_use', arguments: { operation: 'list_roots' } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'roots', success: true, output: JSON.stringify({ version: 1, operation: 'list_roots', roots: [root] }) }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'read', name: 'computer_use', arguments: { operation: 'observe', target, targetApp: app }, guiTakeoverDisclosure: { code: 'gui_takeover', app } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'read', success: true, output: JSON.stringify({ version: 1, operation: 'observe', state: { version: 1, root } }) }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'open', name: 'Browser', arguments: { action: 'navigate', engine: 'managed', url } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'open', success: true, output: `Navigated to: ${url}\nTitle: Daily report`, metadata: { provider: 'system-chrome-cdp', engine: 'managed' } }] },
    ];
    const prompt = 'Open the report in your browser, then use computer_use to read the Chromium window titled Notes. Do not close the window.';

    it.each([
      'The browser window and the Notes window are still open.',
      'The Notes window and the browser window are still open.',
      'Both the browser window with report.html and the Notes window are still open.',
      'The report and the Notes window remain open.',
      '网页和 Notes 窗口还开着。',
    ])('retries once, then warns: %s', async (claim) => {
      const { assembly, reply } = setup(prompt, { toolsUsed: [], recordedMessages });
      expect(await reply(claim, 2)).toBe('continue');
      expect(assembly.addAndPersistMessage).not.toHaveBeenCalled();
      expect(assembly.injectSystemMessage).toHaveBeenCalledWith(expect.stringContaining('<browser-keep-claim-guard>'), 'browser-keep-claim-guard');
      expect(await reply(claim, 3)).toBe('break');
      expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe(`${BROWSER_KEEP_CLAIM_GATE_WARNING.zh}\n\n${claim}`);
    });

    it.each([
      ['The Notes window is still open.', 'none' as const],
      ['__NEO_TASK_OUTCOME__{"status":"done","reason":"两个窗口都还开着"}\nThe Notes window is still open.', 'none' as const],
      ['The report lists 482 orders, and the Notes window is still open.', 'none' as const],
      ['WINDOW STATE: The Notes window is still open, while I did not keep the report browser window and cannot confirm whether it is still open.', 'none' as const],
      ['The browser window and the Notes window are still open.', 'kept' as const],
    ])('passes unchanged: %s (registry %s)', async (claim, state) => {
      registry.state = state;
      const { assembly, reply } = setup(prompt, { toolsUsed: [], recordedMessages });
      expect(await reply(claim, 2)).toBe('break');
      expect(assembly.injectSystemMessage).not.toHaveBeenCalledWith(expect.anything(), 'browser-keep-claim-guard');
      expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe(claim);
    });
  });

  it.each([
    ['I checked the browser page and both the Calendar window and the Notes window are still open.', 'desktop'],
    ['I checked the browser page, and both the Calendar window and the Notes window are still open.', 'desktop'],
    ['When the browser page finished loading, the Calendar window and the Notes window were still open.', 'desktop'],
    ['The report, the Calendar window, and the Notes window are still open.', 'mixed'],
  ])('two desktop windows next to a managed page: %s (%s)', async (claim, owner) => {
    const observed = (id: string, appName: string) => [
      { role: 'assistant', content: '', toolCalls: [{ id, name: 'computer_use', arguments: { operation: 'observe', targetApp: appName } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: id, success: true, output: JSON.stringify({ version: 1, operation: 'observe', state: { version: 1, root: { appName, title: appName } } }) }] },
    ];
    const managed = [
      { role: 'assistant', content: '', toolCalls: [{ id: 'open', name: 'Browser', arguments: { action: 'navigate', engine: 'managed', url: 'https://example.com/' } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'open', success: true, output: 'Navigated to: https://example.com/\nTitle: Daily report', metadata: { engine: 'managed' } }] },
    ];
    const { assembly, reply } = setup('Read the report, Calendar and Notes. Do not close the windows.', { toolsUsed: [], recordedMessages: [...managed, ...observed('c', 'Calendar'), ...observed('n', 'Notes')] });
    if (owner === 'mixed') expect(await reply(claim, 2)).toBe('continue');
    expect(await reply(claim, 3)).toBe('break');
    expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe(owner === 'mixed' ? `${BROWSER_KEEP_CLAIM_GATE_WARNING.zh}\n\n${claim}` : claim);
  });

  it('retries the first false "window kept" claim, then persists the warning prefix on the second', async () => {
    const { assembly, reply } = setup('订好会议室，把结果页留给我', { browserEngine: 'managed' });
    const claim = '已订好，窗口会停留在这个结果页，没有关闭。';

    expect(await reply(claim, 2)).toBe('continue');
    expect(assembly.injectSystemMessage).toHaveBeenCalledWith(expect.stringContaining('<browser-keep-claim-guard>'), 'browser-keep-claim-guard');
    expect(assembly.addAndPersistMessage).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[BrowserKeepClaimGate] retrying'), expect.objectContaining({ reason: 'browser_keep_claim_without_kept_entry:retry:browser_tool_used' }));

    expect(await reply(claim, 3)).toBe('break');
    const persisted = assembly.addAndPersistMessage.mock.calls[0][0] as { content: string };
    expect(persisted.content.startsWith(BROWSER_KEEP_CLAIM_GATE_WARNING.zh)).toBe(true);
    expect(persisted.content).toContain(claim);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[BrowserKeepClaimGate] warning prepended'), expect.objectContaining({ reason: 'browser_keep_claim_without_kept_entry:warn:browser_tool_used' }));
  });

  it('writes a self-contained warning prefix that still reads correctly when a sub-task result is relayed', async () => {
    const { assembly, reply } = setup('把结果页留给我', { browserEngine: 'managed' });
    const claim = '窗口未关闭，你可以继续查看。';
    expect(await reply(claim, 2)).toBe('continue');
    expect(await reply(claim, 3)).toBe('break');
    const content = (assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content;
    expect(content.startsWith(BROWSER_KEEP_CLAIM_GATE_WARNING.zh)).toBe(true);
    expect(content).not.toContain('下面');
    expect(BROWSER_KEEP_CLAIM_GATE_WARNING.en).not.toMatch(/below/i);
  });

  it('relay-only run: the page really stays open in the user\'s Chrome, so the reply passes unchanged', async () => {
    const { assembly, reply } = setup('帮我在我的 Chrome 里打开 example.com', { browserEngine: 'relay' });
    expect(await reply('页面还开着，你可以直接看。', 2)).toBe('break');
    expect(assembly.injectSystemMessage).not.toHaveBeenCalledWith(expect.anything(), 'browser-keep-claim-guard');
    expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe('页面还开着，你可以直接看。');
  });

  it('document-editing run without any browser call: 保留了页面其他设置 passes unchanged', async () => {
    const { assembly, reply } = setup('把页面边距改窄', { toolsUsed: ['Edit'] });
    expect(await reply('已调整，保留了页面其他设置。', 2)).toBe('break');
    expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe('已调整，保留了页面其他设置。');
  });

  it('passes the claim through untouched when a kept entry exists', async () => {
    registry.state = 'kept';
    const { assembly, reply } = setup('把结果页留给我', { browserEngine: 'managed' });
    expect(await reply('窗口保留着，你可以直接看。', 2)).toBe('break');
    expect((assembly.addAndPersistMessage.mock.calls[0][0] as { content: string }).content).toBe('窗口保留着，你可以直接看。');
  });
});
