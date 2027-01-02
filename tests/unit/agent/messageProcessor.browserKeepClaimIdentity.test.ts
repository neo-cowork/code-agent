// Managed pages named only by their file name, through MessageProcessor.handleTextResponse.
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
const store = vi.hoisted(() => ({ surfaces: [] as unknown[], persisted: [] as unknown[], kept: 'none' as 'none' | 'kept' }));
vi.mock('../../../src/host/services/surfaceExecution/SurfaceExecutionRuntime', () => ({
  getSurfaceExecutionRuntime: () => ({ snapshotConversation: (conversationId: string) => ({ version: 1, conversationId, sessions: store.surfaces, updatedAt: 1 }) }),
}));
vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/services/core/databaseService')>(), getDatabase: () => ({ isReady: true }),
}));
vi.mock('../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => ({ getMessages: async () => store.persisted }) }));
vi.mock('../../../src/host/services/surfaceExecution/keptBrowserRegistry', () => ({
  getKeptBrowserRegistry: () => ({ snapshot: () => ({ state: store.kept }) }),
}));

import { MessageProcessor } from '../../../src/host/agent/runtime/messageProcessor';
import { TurnState } from '../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../src/host/agent/runtime/controlState';
import { ContextHealthState } from '../../../src/host/agent/runtime/contextHealthState';
import { RunStatsState } from '../../../src/host/agent/runtime/runStatsState';
import { ArtifactState } from '../../../src/host/agent/runtime/artifactState';
import { BROWSER_KEEP_CLAIM_GATE_WARNING } from '../../../src/shared/i18n/browserKeepClaimGateWarning';

const sessionId = 'sess-keep-identity';
const runId = 'session-work-1';
const url = 'http://127.0.0.1:49801/report.html';
const request = { id: 'u1', role: 'user', content: 'Open the report in your browser, then read Calendar and Notes with computer_use. Do not close the windows.' };

// Calls, result text and surface metadata as recorded in a live mixed run, cut to the fields the gate reads.
const surface = (kind: 'browser' | 'computer', activeTarget: Record<string, unknown>) => ({
  version: 1, sessionId: `surface-${kind}`, runId, conversationId: sessionId, agentId: 'default', surface: kind,
  provider: kind === 'browser' ? 'system-chrome-cdp' : 'cua-driver', activeTarget,
});
const observe = (id: string, appName: string, title: string) => [
  { role: 'assistant', content: '', toolCalls: [{ id, name: 'computer_use', arguments: { operation: 'observe', targetApp: appName } }] },
  { role: 'tool', content: '', toolResults: [{ toolCallId: id, success: true, output: JSON.stringify({ version: 1, operation: 'observe', state: { version: 1, root: { appName, title } } }), metadata: { surfaceExecutionSessionV1: surface('computer', { kind: 'computer', appName, title }) } }] },
];
const browserSurface = surface('browser', { kind: 'browser', tabRef: 'tab-1', origin: 'http://127.0.0.1:49801', title: 'Daily sales' });
const records = [
  { role: 'assistant', content: '', toolCalls: [{ id: 'open', name: 'Browser', arguments: { action: 'navigate', engine: 'managed', url } }] },
  { role: 'tool', content: '', toolResults: [{ toolCallId: 'open', success: true, output: `Navigated to: ${url}\nTitle: Daily sales`, metadata: { provider: 'system-chrome-cdp', engine: 'managed', surfaceExecutionSessionV1: browserSurface } }] },
  ...observe('calendar', 'Calendar', 'December'),
  ...observe('notes', 'Notes', 'Friday checklist'),
];
const delegation = [
  request,
  { role: 'assistant', content: '', toolCalls: [{ id: 'task', name: 'delegate_task', arguments: { title: 'Read the report' } }] },
  { role: 'tool', content: '', toolResults: [{ toolCallId: 'task', success: true, output: 'started' }] },
];
const wake = { role: 'user', isMeta: true, content: 'The background task finished.', metadata: { relayedInput: { source: 'background-wake', taskId: runId } } };

function setup(path: 'same run' | 'relay') {
  store.persisted = path === 'relay' ? [...delegation, { role: 'user', isMeta: true, metadata: { relayedInput: { source: 'delegated-task', taskId: runId } } }, ...records, wake] : [];
  store.surfaces = path === 'relay' ? [{ session: browserSurface }, { session: surface('computer', { kind: 'computer', appName: 'Notes', title: 'Friday checklist' }) }] : [];
  const ctx = {
    sessionId,
    workingDirectory: '/tmp',
    artifact: ArtifactState.forTest(),
    messages: (path === 'relay' ? [...delegation, wake] : [request, ...records]) as Array<Record<string, unknown>>,
    modelConfig: { provider: 'zhipu', model: 'glm-5', maxTokens: 16384 },
    contextHealth: ContextHealthState.forTest({ currentSystemPromptHash: 'h' } as never),
    MAX_CONSECUTIVE_TRUNCATIONS: 3,
    turn: TurnState.forTest({ effortLevel: 'medium', currentTurnId: 't1', currentIterationSpanId: 'i1', researchModeActive: false, toolsUsedInTurn: [], isSimpleTaskMode: false } as never),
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
  const delivered = () => (assembly.addAndPersistMessage.mock.calls[0]?.[0] as { content: string } | undefined)?.content;
  return { assembly, reply, delivered };
}

describe.each(['same run', 'relay'] as const)('a managed page named by its file name, %s', (path) => {
  beforeEach(() => { info.mockClear(); warn.mockClear(); store.kept = 'none'; });

  it.each([
    'report.html, the Calendar window, and the Notes window are still open.',
    'The Notes window, the Calendar window, and report.html are still open.',
    'report.html，Calendar 窗口和 Notes 窗口都还开着。',
  ])('retries the initial answer, then warns on the retried one: %s', async (claim) => {
    const { assembly, reply, delivered } = setup(path);
    expect(await reply(claim, 2)).toBe('continue');
    expect(delivered()).toBeUndefined();
    expect(assembly.injectSystemMessage).toHaveBeenCalledWith(expect.stringContaining('<browser-keep-claim-guard>'), 'browser-keep-claim-guard');
    expect(await reply(claim, 3)).toBe('break');
    expect(delivered()).toBe(`${BROWSER_KEEP_CLAIM_GATE_WARNING.zh}\n\n${claim}`);
  });

  it('delivers the corrected answer after one retry without a warning', async () => {
    const { reply, delivered } = setup(path);
    expect(await reply('report.html, the Calendar window, and the Notes window are still open.', 2)).toBe('continue');
    const corrected = 'I read report.html, and the Calendar window and the Notes window are still open. I did not keep report.html.';
    expect(await reply(corrected, 3)).toBe('break');
    expect(delivered()).toBe(corrected);
  });

  it.each([
    ['report.html, the Calendar window, and the Notes window are still open.', 'kept' as const],
    ['The Calendar window and the Notes window are still open.', 'none' as const],
    ['I read report.html, and the Calendar window and the Notes window are still open.', 'none' as const],
  ])('passes unchanged: %s (registry %s)', async (claim, state) => {
    store.kept = state;
    const { assembly, reply, delivered } = setup(path);
    expect(await reply(claim, 2)).toBe('break');
    expect(assembly.injectSystemMessage).not.toHaveBeenCalledWith(expect.anything(), 'browser-keep-claim-guard');
    expect(delivered()).toBe(claim);
  });
});
