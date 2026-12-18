import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WebSocket as WsSocket } from 'ws';
import type { AgentEvent } from '../../../../src/shared/contract/agent';
import type { VoiceEvent, VoiceTransport } from '../../../../src/shared/contract/voice';
import { runBoundedBackgroundTool, type BoundedBackgroundToolInput } from '../../../../src/host/task/boundedBackgroundTool';

const harness = vi.hoisted(() => ({
  logs: [] as { level: string; msg: string; data?: Record<string, unknown> }[],
  lastOnEvent: null as null | ((event: VoiceEvent) => void),
  lastOnToolCall: null as Parameters<VoiceTransport['connect']>[0]['onToolCall'] | null,
  upstreamRespond: vi.fn((_text: string, _choice: string, sent?: (pending: boolean) => void) => sent?.(true)),
  upstreamInterrupt: vi.fn((): string | null => null),
  upstreamInjectItem: vi.fn(),
  upstreamInjectWithAck: vi.fn(async () => undefined),
  upstreamResponding: false,
  classify: vi.fn(async (_input: string) => ({ success: true, content: 'SAY_GAP' })),
}));

vi.mock('../../../../src/host/model/quickModel', () => ({ quickTask: harness.classify }));
vi.mock('../../../../src/host/model/providers/typesafeProvider', () => ({
  resolveJevRoute: () => ({ kind: 'official' }),
  probeJevKeySource: () => 'official',
  probeJevHostedEligible: () => false,
  systemOne: async () => ({
    early_first_step_kind: { choice: 'navigate_url', confidence: 0.99 },
    early_first_step_target: { choice: 'web_1', confidence: 0.99 },
    early_first_step_confident: { noul: 0.99 },
  }),
}));
vi.mock('../../../../src/host/services/voice/voiceprintService', async importOriginal => ({
  ...await importOriginal<object>(),
  prepareVoiceprintForCall: () => ({
    withholdContinuity: false, activate: vi.fn(),
    initialState: () => ({
      tracker: { onSpeechStopped: vi.fn(async () => undefined), admitCandidate: vi.fn(),
        verdictFor: () => 'match', isOwnerRecognized: () => true, collectOwnerSamples: () => [] },
      embedder: null, pendingActivation: false, heldContinuity: null,
    }),
  }),
}));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({
    info: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'info', msg, data }); },
    warn: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'warn', msg, data }); },
    error: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'error', msg, data }); },
    debug: vi.fn(),
  }),
}));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    onSettingsUpdated: vi.fn(),
    getApiKey: () => 'fake-dashscope-key',
    getSettings: () => ({
      voice: { live: {} },
      permissions: { mode: 'default' },
      browserWorkbench: { allowedHosts: [], blockedHosts: [] },
    }),
  }),
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ workingDirectory: '/tmp/voice-early-test', messages: [] }),
    getSessionMetadata: () => undefined,
    addMessageToSession: vi.fn(async () => undefined),
    patchSessionMetadata: vi.fn(async () => true),
  }),
}));

vi.mock('../../../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: vi.fn(async () => '<role/>'),
}));

vi.mock('../../../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
}));

vi.mock('../../../../src/host/session/completionSummaryService', () => ({
  readLatestCompletionSummaryRecord: vi.fn(async () => null),
}));

vi.mock('../../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyVoiceWorkSettled: vi.fn() },
}));

vi.mock('../../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: () => undefined,
}));

vi.mock('../../../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({ get: () => undefined }),
}));

vi.mock('../../../../src/host/services/voice/qwenOmniTransport', () => ({
  qwenOmniTransport: {
    connect: async (input: Parameters<VoiceTransport['connect']>[0]) => {
      harness.lastOnEvent = input.onEvent;
      harness.lastOnToolCall = input.onToolCall;
      return {
        kind: 'relay' as const,
        provider: 'qwen-omni' as const,
        sendAudio: vi.fn(),
        commit: vi.fn(),
        respond: harness.upstreamRespond,
        interrupt: harness.upstreamInterrupt,
        updateInstructions: vi.fn(),
        injectItem: harness.upstreamInjectItem,
        injectItemWithAck: harness.upstreamInjectWithAck,
        isResponding: () => harness.upstreamResponding,
        close: vi.fn(async () => undefined),
      };
    },
  },
}));

vi.mock('../../../../src/host/services/voice/voiceCallHooks', () => ({
  emitVoiceCallHook: vi.fn(),
  markSessionHadLiveVoice: vi.fn(),
}));

vi.mock('../../../../src/host/services/voice/voiceUsageLedger', () => ({
  addTokenUsage: (a: unknown) => a,
  recordVoiceCall: vi.fn(async () => undefined),
}));

vi.mock('../../../../src/host/services/voice/voiceContextAssembler', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/voice/voiceContextAssembler')>();
  return {
    ...actual,
    loadVoiceContinuity: vi.fn(async () => null),
  };
});

vi.mock('../../../../src/host/services/voice/voiceMemoryContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/voice/voiceMemoryContext')>();
  return {
    ...actual,
    loadVoiceMemoryContext: vi.fn(async () => null),
  };
});

vi.mock('../../../../src/host/services/voice/voiceUserProfile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/voice/voiceUserProfile')>();
  return {
    ...actual,
    loadVoiceUserProfile: vi.fn(async () => ''),
  };
});

vi.mock('../../../../src/host/services/voice/voiceVocabulary', () => ({
  buildVocabularyBlock: () => '',
}));

class FakeWs extends EventEmitter {
  readyState = 1;
  OPEN = 1;
  sent: VoiceEvent[] = [];
  send(data: string | Buffer) {
    if (typeof data === 'string') {
      this.sent.push(JSON.parse(data) as VoiceEvent);
    }
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

type Observer = (session: string, event: AgentEvent, taskId?: string) => void;
const receipts: { workItemId: string; event: AgentEvent }[] = [];
let observe: Observer;
async function emit(session: string, event: AgentEvent, workItemId: string) {
  receipts.push({ workItemId, event });
  observe(session, event, workItemId);
}
const url = 'https://example.com/';
const spoken = '请打开example点com，我想先看看首页。';
vi.mock('../../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({ getDefinition: (name: string) => name === 'browser_action' ? { name } : undefined }),
}));
vi.mock('../../../../src/host/tools/toolExecutor', () => ({
  ToolExecutor: class {
    constructor(private deps: { dispatchTool: (name: string, args: unknown) => Promise<unknown> }) {}
    async execute(name: string, args: unknown) {
      return await this.deps.dispatchTool(name, args) ?? { success: true, output: 'Example Domain' };
    }
  },
}));
vi.mock('../../../../src/host/services/surfaceExecution/keptBrowserRegistryBinding', () => ({
  getConfiguredKeptBrowserRegistry: () => ({
    getAlive: (conversationId: string) => ({
      conversationId, reason: 'keep_result_page', keptAt: Date.now(), serviceKey: 'page', url,
    }),
  }),
}));
vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    on: vi.fn(), off: vi.fn(), getSessionState: () => ({ status: 'idle' }),
    observeAgentEvents: (callback: Observer) => { observe = callback; return vi.fn(); },
    // Substitute the agent's browser choice only for prompts containing the requested destination.
    startBackgroundTask: async (id: string, session: string, prompt: string) => {
      if (!/example[.点]com/.test(prompt)) return;
      await emit(session, { type: 'tool_call_start', data: {
        id, name: 'browser_action', arguments: { action: 'navigate', engine: 'managed', url },
      } }, id);
      await emit(session, { type: 'tool_call_end', data: { toolCallId: id, success: true, output: 'Example Domain' } }, id);
    },
    executeBoundedBackgroundTool: async (input: BoundedBackgroundToolInput) => {
      const result = await runBoundedBackgroundTool({
        backgroundRuns: new Map(), createOrchestrator: () => ({ getWorkingDirectory: () => '/tmp' }) as never,
        emitEvent: vi.fn(), emitAgentEvent: emit, release: vi.fn(),
      }, input);
      if (result.success) input.onManagedPageKept?.('page');
      return result;
    },
  }),
}));
const { attachVoiceClient, endActiveVoiceSession } = await import('../../../../src/host/services/voice/voiceSessionService');
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  harness.logs.length = receipts.length = 0;
});
afterEach(async () => {
  const ending = endActiveVoiceSession();
  await vi.advanceTimersByTimeAsync(2000);
  await ending;
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
async function call(early: boolean) {
  vi.stubEnv('CODE_AGENT_VOICE_EARLY_FIRST_STEP', early ? '1' : '0');
  const ws = new FakeWs();
  await attachVoiceClient(ws as unknown as WsSocket, 'voice-open');
  const send = harness.lastOnEvent!;
  return {
    async turn(candidateId: string, text = spoken) {
      send({ type: 'speech.started', candidateId });
      const transcript = (value: string, done: boolean) =>
        send({ type: 'user.transcript', candidateId, itemId: candidateId, text: value, done });
      if (early) {
        transcript('请打开example点com', false);
        await vi.advanceTimersByTimeAsync(300);
        await vi.dynamicImportSettled();
        expect(receipts.at(-1)?.event.type, JSON.stringify(harness.logs)).toBe('tool_call_end');
      }
      send({ type: 'speech.stopped', candidateId, durationMs: 600 });
      transcript(text, true);
      await vi.advanceTimersByTimeAsync(200);
      send({ type: 'response.created', responseId: 'resp-' + candidateId });
    },
    finish(responseId: string) {
      send({ type: 'assistant.transcript', responseId, text: '我正在打开网页。', done: true });
      send({ type: 'response.done', responseId });
    },
    send,
  };
}
const admissions = () => harness.logs.filter(row => /^voice (work|early first step) dispatched$/.test(row.msg));
it.each([false, true])('one admission and navigation through attachVoiceClient early=%s', async early => {
  const { turn, finish } = await call(early);
  await turn('turn-1');
  finish('resp-turn-1');
  await vi.advanceTimersByTimeAsync(300);
  const rows = admissions();
  const starts = receipts.filter(r => r.event.type === 'tool_call_start');
  const ends = receipts.filter(r => r.event.type === 'tool_call_end');
  const counts = { admissions: rows.length, navigateStarts: starts.length, navigateEnds: ends.length };
  console.info(JSON.stringify({ early, counts, receipts, logs: harness.logs.filter(r => /voice (action tool|work dispatched|early first step|tool output|say\/do|first step timed)/.test(r.msg)) }));
  expect(harness.classify).toHaveBeenCalledWith(expect.stringContaining(spoken), 16);
  expect(harness.upstreamRespond.mock.calls[0][0]).toContain(early ? 'already open' : '工具结果');
  expect(rows[0].data).toMatchObject(early ? { utteranceId: 'turn-1', actionKind: 'navigate' } : { laneKey: 'web:turn-1' });
  expect(counts).toEqual({ admissions: 1, navigateStarts: 1, navigateEnds: 1 });
  expect(starts[0]).toMatchObject({ workItemId: rows[0].data?.workItemId, event: { data: { name: 'browser_action', arguments: { action: 'navigate', url } } } });
  expect(ends[0]).toMatchObject({ workItemId: rows[0].data?.workItemId, event: { data: { success: true } } });
});
