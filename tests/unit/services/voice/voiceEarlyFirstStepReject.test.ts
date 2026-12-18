// 提前第一步「没接受」拒绝回执的生产路径测试：每段没拿到提前打开的语音都该落
// 恰好一条结构化回执，写清卡在停顿检测（input）、候选提取（candidates）、声纹（speaker）、
// Jev（jev）还是过时失效（stale），分数量出来就带、没量出来显式 null。
//  harness 形状照抄 tests/unit/voiceEarlyFirstStep.test.ts：假 transport / 假 Jev / 假 TaskManager，
// 全部从 attachVoiceClient 生产入口进。不回改被测代码、不mock被测模块本身。

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { WebSocket as WsSocket } from 'ws';
import { applyAppGrantsSchema } from '../../../../src/host/services/core/database/schemaAppGrants';
import type { AgentEvent } from '../../../../src/shared/contract/agent';
import type { VoiceEvent, VoiceTransport } from '../../../../src/shared/contract/voice';
import type { JevAnswers, JevQuestionSpec } from '../../../../src/shared/constants/jevQuestions';
import type { ToolDefinition } from '../../../../src/shared/contract';
import type { ToolExecutionResult } from '../../../../src/host/tools/types';
import type { BoundedBackgroundToolInput } from '../../../../src/host/task/boundedBackgroundTool';
import { runBoundedBackgroundTool, cancelBackgroundRun } from '../../../../src/host/task/boundedBackgroundTool';

type FakeTaskEvent = { type: string; sessionId: string; data: Record<string, unknown> };
type Observer = (session: string, event: AgentEvent, taskId?: string) => void;

const harness = vi.hoisted(() => ({
  listeners: new Set<(event: FakeTaskEvent) => void>(),
  observers: new Set<Observer>(),
  logs: [] as Array<{ level: string; msg: string; data?: Record<string, unknown> }>,
  toolCalls: [] as Array<{ toolName: string; params: Record<string, unknown> }>,
  permissionBehavior: 'deny' as 'allow' | 'deny' | 'pending',
  jevRouteAvailable: true,
  jevCalls: [] as Array<{ state: Record<string, unknown>; questions: Record<string, JevQuestionSpec> }>,
  jevResponder: null as null | ((state: Record<string, unknown>, questions: Record<string, JevQuestionSpec>) => Promise<JevAnswers>),
  speakerVerdicts: new Map<string, 'match' | 'mismatch' | 'unknown'>(),
  evaluatePartialImpl: null as null | ((candidateId: string, startedAt: number) => Promise<'match' | 'mismatch' | 'unknown'>),
  pendingVoiceprintActivation: false,
  startBackgroundTask: vi.fn(async (_id: string) => undefined),
  backgroundRuns: new Map<string, unknown>(),
  lastOnEvent: null as null | ((event: VoiceEvent) => void),
  lastOnToolCall: null as null | Parameters<VoiceTransport['connect']>[0]['onToolCall'],
  upstreamRespond: vi.fn((_instructions?: string, _toolChoice?: string, onSent?: (outstanding: boolean) => void) => onSent?.(true)),
  upstreamInjectItem: vi.fn(),
  upstreamInjectWithAck: vi.fn(async (_text: string) => undefined),
  upstreamInterrupt: vi.fn(() => null as string | null),
  permissionRequestSeq: 0,
}));

type FakeToolEntry = ToolDefinition & {
  execute: (params: Record<string, unknown>, context: unknown) => Promise<ToolExecutionResult>;
};

function makeToolDefinitions(): Record<string, FakeToolEntry> {
  const execute = (toolName: string) => async (params: Record<string, unknown>): Promise<ToolExecutionResult> => {
    harness.toolCalls.push({ toolName, params: { ...params } });
    return { success: true, output: `Executed ${toolName}` };
  };
  return {
    'mcp__cua-driver__launch_app': {
      name: 'mcp__cua-driver__launch_app',
      description: 'Launch an application via cua-driver',
      requiresPermission: true,
      permissionLevel: 'write',
      outputSchema: { type: 'string' },
      inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      execute: execute('mcp__cua-driver__launch_app'),
    },
  };
}

vi.mock('../../../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => makeToolDefinitions()[name],
    execute: async (name: string, params: Record<string, unknown>, context: unknown) => {
      const def = makeToolDefinitions()[name];
      if (!def) return { success: false, error: `Unknown tool: ${name}` };
      return def.execute(params, context as never);
    },
  }),
}));

vi.mock('../../../../src/host/model/providers/typesafeProvider', () => ({
  resolveJevRoute: () => (harness.jevRouteAvailable
    ? { kind: 'official', endpoint: 'https://jev.test/decisions', model: 'jev-1.13.0', apiKey: 'test-key' }
    : null),
  probeJevKeySource: () => (harness.jevRouteAvailable ? 'official' : 'none'),
  probeJevHostedEligible: () => false,
  systemOne: async (state: Record<string, unknown>, questions: Record<string, JevQuestionSpec>) => {
    if ('risk' in questions) {
      return {
        risk: { choice: 'reversible_write', confidence: 0.9 },
        needs_human: { noul: 0.9 },
        touches_secrets: { noul: 0.05 },
        config_or_credential_access: { noul: 0.05 },
      };
    }
    harness.jevCalls.push({ state, questions });
    if (harness.jevResponder) return harness.jevResponder(state, questions);
    if ('speech_kind' in questions) {
      return { speech_kind: { choice: 'to_assistant', confidence: 0.95 } };
    }
    const candidates = (state.candidates ?? {}) as Record<string, { kind: string; label: string }>;
    const entries = Object.entries(candidates);
    if (entries.length !== 1) {
      return {
        early_first_step_kind: { choice: 'defer', confidence: 0.9 },
        early_first_step_target: { choice: 'none', confidence: 0.9 },
        early_first_step_confident: { noul: 0.1 },
      };
    }
    const [key, candidate] = entries[0];
    return {
      early_first_step_kind: {
        choice: candidate.kind === 'open_application' ? 'open_app' : 'navigate_url',
        confidence: 0.94,
      },
      early_first_step_target: { choice: key, confidence: 0.95 },
      early_first_step_confident: { noul: 0.93 },
    };
  },
}));

vi.mock('../../../../src/host/telemetry/telemetryService', () => ({
  getTelemetryService: () => ({
    startSpan: () => ({ spanId: 'span-1' }),
    endSpan: () => undefined,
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
    getSession: async () => ({ workingDirectory: '/tmp/voice-reject-test', messages: [] }),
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
        isResponding: () => false,
        close: vi.fn(async () => undefined),
      };
    },
  },
}));

vi.mock('../../../../src/host/services/voice/voiceprintService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/voice/voiceprintService')>();
  return {
    ...actual,
    prepareVoiceprintForCall: () => ({
      withholdContinuity: false,
      activate: () => undefined,
      initialState: () => ({
        tracker: {
          feed: vi.fn(),
          onSpeechStopped: vi.fn(async () => undefined),
          admitCandidate: vi.fn(),
          verdictFor: (candidateId: string) => harness.speakerVerdicts.get(candidateId) ?? 'match',
          ...(harness.evaluatePartialImpl
            ? { evaluatePartial: (candidateId: string, startedAt: number) => harness.evaluatePartialImpl!(candidateId, startedAt) }
            : {}),
          isOwnerRecognized: () => true,
          collectOwnerSamples: () => [],
        },
        embedder: null,
        pendingActivation: harness.pendingVoiceprintActivation,
        heldContinuity: null,
      }),
    }),
  };
});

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
  return { ...actual, loadVoiceContinuity: vi.fn(async () => null) };
});

vi.mock('../../../../src/host/services/voice/voiceMemoryContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/voice/voiceMemoryContext')>();
  return { ...actual, loadVoiceMemoryContext: vi.fn(async () => null) };
});

vi.mock('../../../../src/host/services/voice/voiceUserProfile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/host/services/voice/voiceUserProfile')>();
  return { ...actual, loadVoiceUserProfile: vi.fn(async () => '') };
});

vi.mock('../../../../src/host/services/voice/voiceVocabulary', () => ({
  buildVocabularyBlock: () => '',
}));

vi.mock('../../../../src/host/task', () => ({
  getTaskManager: () => ({
    on: (_event: string, listener: (event: FakeTaskEvent) => void) => harness.listeners.add(listener),
    off: (_event: string, listener: (event: FakeTaskEvent) => void) => harness.listeners.delete(listener),
    observeAgentEvents: (observer: Observer) => {
      harness.observers.add(observer);
      return () => harness.observers.delete(observer);
    },
    getSessionState: () => ({ status: 'idle' }),
    startBackgroundTask: harness.startBackgroundTask,
    cancelBackgroundTask: (taskId: string) => cancelBackgroundRun(harness.backgroundRuns as never, taskId),
    executeBoundedBackgroundTool: (input: BoundedBackgroundToolInput) =>
      runBoundedBackgroundTool({
        backgroundRuns: harness.backgroundRuns as never,
        createOrchestrator: () => ({
          getWorkingDirectory: () => '/tmp/voice-reject-test',
          cancel: async () => undefined,
          requestInteractiveToolPermission: async () => {
            if (harness.permissionBehavior === 'allow') return { approved: true, approvalSource: 'user' };
            return { approved: false, denialSource: 'user' };
          },
        } as never),
        emitEvent: () => undefined,
        emitAgentEvent: async () => undefined,
        release: () => undefined,
      }, input),
  }),
}));

await import('../../../../src/host/tools/toolExecutor');
const { attachVoiceClient, endActiveVoiceSession } = await import('../../../../src/host/services/voice/voiceSessionService');
const { bindAppGrantDatabase, mintAppGrantSession, revokeAppSessionGrant, revokeAppGrant } = await import('../../../../src/host/permissions/appGrantStore');

const grantDb = new Database(':memory:');
applyAppGrantsSchema(grantDb, { info: () => undefined, warn: () => undefined, debug: () => undefined, error: () => undefined } as never);
bindAppGrantDatabase(grantDb, true);

class FakeWs extends EventEmitter {
  readyState = 1;
  OPEN = 1;
  send(data: string | Buffer) {
    if (typeof data === 'string') JSON.parse(data);
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
}

const EPOCH = 1_800_000_000_000;
const SESSION_ID = 'session-reject-1';

function rejectRows() {
  return harness.logs.filter((entry) => entry.msg === 'voice early first step rejected');
}

// 打断判官（speech_kind）在同一条链上也会发问；提前打开判定只看自己那组问题。
function earlyStepJevCalls() {
  return harness.jevCalls.filter((call) => 'early_first_step_kind' in call.questions);
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe('voice early first-step rejection receipts (production path)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    delete process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP;
    delete process.env.CODE_AGENT_JEV_VOICE_INTERRUPT;
    harness.logs.length = 0;
    harness.toolCalls.length = 0;
    harness.jevCalls.length = 0;
    harness.jevResponder = null;
    harness.jevRouteAvailable = true;
    harness.permissionBehavior = 'deny';
    harness.speakerVerdicts.clear();
    harness.evaluatePartialImpl = null;
    harness.pendingVoiceprintActivation = false;
    harness.backgroundRuns.clear();
    harness.startBackgroundTask.mockClear();
    harness.upstreamRespond.mockClear();
    harness.upstreamInjectItem.mockClear();
    harness.upstreamInjectWithAck.mockClear();
    harness.upstreamInterrupt.mockClear();
    revokeAppSessionGrant(SESSION_ID, 'name:calculator');
    revokeAppGrant('name:calculator');
  });

  afterEach(async () => {
    const ending = endActiveVoiceSession();
    await vi.advanceTimersByTimeAsync(2_000);
    await ending;
    revokeAppSessionGrant(SESSION_ID, 'name:calculator');
    revokeAppGrant('name:calculator');
    delete process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP;
    delete process.env.CODE_AGENT_JEV_VOICE_INTERRUPT;
    vi.useRealTimers();
    if (process.env.VOICE_REJECT_TRACE === '1' && rejectRows().length > 0) {
      for (const row of rejectRows()) {
        process.stdout.write(`TRACE_REJECT_ROW=${JSON.stringify(row.data)}\n`);
      }
    }
    // 回执字段是受控词表 + 数字 + 合成 id，绝不许夹带字幕原文或目标名。
    for (const row of rejectRows()) {
      expect(JSON.stringify(row.data)).not.toContain('Calculator');
      expect(JSON.stringify(row.data)).not.toContain('weather');
    }
  });

  async function startCall() {
    const ws = new FakeWs();
    await attachVoiceClient(ws as unknown as WsSocket, SESSION_ID);
    expect(harness.lastOnEvent).not.toBeNull();
    return { ws, onEvent: harness.lastOnEvent!, onToolCall: harness.lastOnToolCall! };
  }

  it('final-only turn: no pre-stop partial input is an input-stage rejection with explicitly absent scores', async () => {
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-final-only' });
    vi.advanceTimersByTime(600);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-final-only', durationMs: 600 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-final-only', itemId: 'turn-final-only' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      candidateId: 'utt-final-only',
      stage: 'input',
      reason: 'no_pre_stop_partial',
      kindConfidence: null,
      targetConfidence: null,
      readyNoul: null,
    });
    expect(earlyStepJevCalls()).toHaveLength(0);
  });

  it('late-partial turn: a partial first arriving after speech stop is distinguished from a missing one', async () => {
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-late-partial' });
    vi.advanceTimersByTime(600);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-late-partial', durationMs: 600 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-late-partial', itemId: 'turn-late-partial' });
    await flushMicrotasks();
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-late-partial', itemId: 'turn-late-partial' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      candidateId: 'utt-late-partial',
      stage: 'input',
      reason: 'late_partial',
    });
    expect(earlyStepJevCalls()).toHaveLength(0);
  });

  it('absent candidate: non-open speech is a candidates-stage rejection', async () => {
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-no-cand' });
    onEvent({ type: 'user.transcript', text: 'What is the weather in Tokyo today?', done: false, candidateId: 'utt-no-cand', itemId: 'turn-no-cand' });
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-no-cand', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'What is the weather in Tokyo today?', done: true, candidateId: 'utt-no-cand', itemId: 'turn-no-cand' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      stage: 'candidates',
      reason: 'no_candidate',
      kindConfidence: null,
      targetConfidence: null,
      readyNoul: null,
    });
  });

  it('ambiguous candidates: multiple open targets are a candidates-stage rejection', async () => {
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-ambig' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator or Notes', done: false, candidateId: 'utt-ambig', itemId: 'turn-ambig' });
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-ambig', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator or Notes', done: true, candidateId: 'utt-ambig', itemId: 'turn-ambig' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      stage: 'candidates',
      reason: 'ambiguous_candidates',
    });
    expect(earlyStepJevCalls()).toHaveLength(0);
  });

  it('jev low confidence carries the measured kind/target/readiness scores', async () => {
    harness.jevResponder = async () => ({
      early_first_step_kind: { choice: 'open_app', confidence: 0.4 },
      early_first_step_target: { choice: 'app_1', confidence: 0.9 },
      early_first_step_confident: { noul: 0.5 },
    });
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-weak' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-weak', itemId: 'turn-weak' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(50);
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-weak', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-weak', itemId: 'turn-weak' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      stage: 'jev',
      reason: 'low_confidence',
      kindConfidence: 0.4,
      targetConfidence: 0.9,
      readyNoul: 0.5,
    });
    expect(harness.toolCalls).toHaveLength(0);
  });

  it('jev unavailable marks scores explicitly unavailable', async () => {
    harness.jevRouteAvailable = false;
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-no-jev' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-no-jev', itemId: 'turn-no-jev' });
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-no-jev', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-no-jev', itemId: 'turn-no-jev' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      stage: 'jev',
      reason: 'judge_unavailable',
      kindConfidence: null,
      targetConfidence: null,
      readyNoul: null,
    });
  });

  it('jev malformed answer is an invalid-response rejection', async () => {
    harness.jevResponder = async () => ({ early_first_step_kind: { choice: 'open_app', confidence: Number.NaN } } as JevAnswers);
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-malformed' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-malformed', itemId: 'turn-malformed' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(50);
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-malformed', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-malformed', itemId: 'turn-malformed' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      stage: 'jev',
      reason: 'invalid_response',
    });
  });

  it('stale verdict: a valid judge answer landing after speech stop is a stale rejection with measured scores', async () => {
    let resolveJudge!: (answers: JevAnswers) => void;
    harness.jevResponder = () => new Promise<JevAnswers>((resolve) => { resolveJudge = resolve; });
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-stale' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-stale', itemId: 'turn-stale' });
    await flushMicrotasks();
    expect(earlyStepJevCalls()).toHaveLength(1);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-stale', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-stale', itemId: 'turn-stale' });
    await flushMicrotasks();
    // Judge still in flight at final: no receipt yet — the outcome is not decided.
    expect(rejectRows()).toHaveLength(0);
    resolveJudge({
      early_first_step_kind: { choice: 'open_app', confidence: 0.96 },
      early_first_step_target: { choice: 'app_1', confidence: 0.95 },
      early_first_step_confident: { noul: 0.94 },
    });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      stage: 'stale',
      reason: 'stale_verdict',
      kindConfidence: 0.96,
      targetConfidence: 0.95,
      readyNoul: 0.94,
    });
    expect(harness.toolCalls).toHaveLength(0);
  });

  it('coalesces repeated deltas into exactly one receipt per utterance', async () => {
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-repeat' });
    for (let i = 0; i < 5; i++) {
      onEvent({ type: 'user.transcript', text: 'Open Calculator or Notes', done: false, candidateId: 'utt-repeat', itemId: 'turn-repeat' });
      await flushMicrotasks();
    }
    onEvent({ type: 'speech.stopped', candidateId: 'utt-repeat', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator or Notes', done: true, candidateId: 'utt-repeat', itemId: 'turn-repeat' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({ stage: 'candidates', reason: 'ambiguous_candidates' });
  });

  it('emits no reject receipt after acceptance', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-accept' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-accept', itemId: 'turn-accept' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(1);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-accept', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-accept', itemId: 'turn-accept' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(0);
  });

  it('emits no reject receipt for a retracted utterance', async () => {
    let resolveJudge!: (answers: JevAnswers) => void;
    harness.jevResponder = () => new Promise<JevAnswers>((resolve) => { resolveJudge = resolve; });
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-retract' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-retract', itemId: 'turn-retract' });
    await flushMicrotasks();
    expect(earlyStepJevCalls()).toHaveLength(1);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-retract', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator, actually, stop', done: true, candidateId: 'utt-retract', itemId: 'turn-retract' });
    await flushMicrotasks();
    resolveJudge({
      early_first_step_kind: { choice: 'open_app', confidence: 0.96 },
      early_first_step_target: { choice: 'app_1', confidence: 0.95 },
      early_first_step_confident: { noul: 0.94 },
    });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(0);
    expect(harness.toolCalls).toHaveLength(0);
  });

  it('decision incomplete: speech stop during voiceprint wait overwrites an earlier partial verdict instead of leaking it', async () => {
    // 场景（12-17 预审 Nit）：第一条 partial 没有候选记了 no_candidate；改口说出候选后
    // 声纹还在路上窗口就关了——回执必须答「定案没走完」，不许拿上一条 partial 的旧定案充数。
    let resolveVoiceprint!: (verdict: 'match' | 'mismatch' | 'unknown') => void;
    harness.evaluatePartialImpl = () => new Promise<'match' | 'mismatch' | 'unknown'>((resolve) => { resolveVoiceprint = resolve; });
    harness.speakerVerdicts.set('utt-voiceprint-wait', 'unknown');
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-voiceprint-wait' });
    onEvent({ type: 'user.transcript', text: 'What is the weather in Tokyo today?', done: false, candidateId: 'utt-voiceprint-wait', itemId: 'turn-voiceprint-wait' });
    await flushMicrotasks();
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-voiceprint-wait', itemId: 'turn-voiceprint-wait' });
    await flushMicrotasks();
    // 声纹未决，判官还没被咨询。
    expect(earlyStepJevCalls()).toHaveLength(0);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-voiceprint-wait', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-voiceprint-wait', itemId: 'turn-voiceprint-wait' });
    await flushMicrotasks();
    // 评估链还在途：final 先不落回执。
    expect(rejectRows()).toHaveLength(0);
    resolveVoiceprint('match');
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(1);
    expect(rejectRows()[0].data).toMatchObject({
      candidateId: 'utt-voiceprint-wait',
      stage: 'stale',
      reason: 'decision_incomplete',
      kindConfidence: null,
      targetConfidence: null,
      readyNoul: null,
    });
    expect(earlyStepJevCalls()).toHaveLength(0);
  });

  it('emits no receipt at all when the flag is intentionally disabled', async () => {
    process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP = '0';
    const { onEvent } = await startCall();
    onEvent({ type: 'speech.started', candidateId: 'utt-off' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-off', itemId: 'turn-off' });
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-off', durationMs: 700 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-off', itemId: 'turn-off' });
    await flushMicrotasks();
    expect(rejectRows()).toHaveLength(0);
    expect(harness.toolCalls).toHaveLength(0);
  });
});
