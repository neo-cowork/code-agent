import { registerEarlyForegroundCases } from './voiceEarlyForegroundCases';
import { registerEarlyPartialReplayCases } from './voiceEarlyPartialReplayCases';
import { registerAppStopCases } from './voiceAppStopCases';
import { registerVoiceWebOpenCases } from './voiceWebOpenCases';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { WebSocket as WsSocket } from 'ws';
import { applyAppGrantsSchema } from '../../src/host/services/core/database/schemaAppGrants';
import type { AgentEvent } from '../../src/shared/contract/agent';
import type { VoiceEvent, VoiceTransport } from '../../src/shared/contract/voice';
import type { JevAnswers, JevQuestionSpec } from '../../src/shared/constants/jevQuestions';
import type { PermissionAskResult, ToolDefinition } from '../../src/shared/contract';
import type { ToolExecutionResult } from '../../src/host/tools/types';
import type { BoundedBackgroundToolInput } from '../../src/host/task/boundedBackgroundTool';
import { runBoundedBackgroundTool, cancelBackgroundRun } from '../../src/host/task/boundedBackgroundTool';

type FakeTaskEvent = { type: string; sessionId: string; data: Record<string, unknown> };
type Observer = (session: string, event: AgentEvent, taskId?: string) => void;

const harness = vi.hoisted(() => ({
  listeners: new Set<(event: FakeTaskEvent) => void>(),
  observers: new Set<Observer>(),
  spans: [] as Array<{ name: string; attributes: Record<string, unknown> }>,
  logs: [] as Array<{ level: string; msg: string; data?: Record<string, unknown> }>,
  toolCalls: [] as Array<{ toolName: string; params: Record<string, unknown>; startedAt: number; endedAt: number }>,
  permissionRequests: [] as Array<{ tool: string; details?: Record<string, unknown>; requestId: string }>,
  permissionBehavior: 'deny' as 'allow' | 'deny' | 'pending',
  pendingPermissionResolvers: [] as Array<(result: PermissionAskResult) => void>,
  launch: null as null | ((name: string) => ToolExecutionResult),
  frontFails: false,
  listApps: vi.fn(),
  toolExecutionDelayMs: 80,
  cuaLaunchRegistered: true,
  legacyComputerRegistered: true,
  browserActionRegistered: true,
  jevRouteAvailable: true,
  jevCalls: [] as Array<{ state: Record<string, unknown>; questions: Record<string, JevQuestionSpec> }>,
  jevResponder: null as null | ((state: Record<string, unknown>, questions: Record<string, JevQuestionSpec>) => Promise<JevAnswers>),
  speakerVerdicts: new Map<string, 'match' | 'mismatch' | 'unknown'>(),
  speakerPostStopVerdicts: new Map<string, 'match' | 'mismatch' | 'unknown'>(),
  speakerTrackerEnabled: true,
  customTracker: null as null | import('../../src/host/services/voice/speakerIdentity').SpeakerIdentityTracker,
  pendingVoiceprintActivation: false,
  startBackgroundTask: vi.fn(async (_id: string) => undefined),
  cancelIds: [] as string[],
  backgroundRuns: new Map<string, { taskId: string; sessionId: string; status: 'running' | 'cancelling'; orchestrator: { cancel: () => Promise<void>; requestInteractiveToolPermission: (req: { tool: string; details?: Record<string, unknown> }) => Promise<PermissionAskResult>; getWorkingDirectory: () => string } }>(),
  lastOnEvent: null as null | ((event: VoiceEvent) => void),
  lastOnToolCall: null as null | Parameters<VoiceTransport['connect']>[0]['onToolCall'],
  upstreamRespond: vi.fn((_instructions?: string, _toolChoice?: string, onSent?: (outstanding: boolean) => void) => onSent?.(true)),
  upstreamInjectItem: vi.fn(),
  upstreamInjectWithAck: vi.fn(async (_text: string) => undefined),
  upstreamInterrupt: vi.fn(() => null as string | null),
  upstreamResponding: false,
  permissionRequestSeq: 0,
}));

type FakeToolEntry = ToolDefinition & {
  execute: (params: Record<string, unknown>, context: unknown) => Promise<ToolExecutionResult>;
};

function makeToolDefinitions(): Record<string, FakeToolEntry> {
  const execute = (toolName: string) => async (params: Record<string, unknown>): Promise<ToolExecutionResult> => {
    const startedAt = Date.now();
    if (harness.toolExecutionDelayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, harness.toolExecutionDelayMs));
    }
    const endedAt = Date.now();
    harness.toolCalls.push({ toolName, params: { ...params }, startedAt, endedAt });
    if (toolName === 'mcp__cua-driver__launch_app') {
      return harness.launch?.(String(params.name)) ?? {
        success: true, output: 'Launched',
        metadata: { mcpStructuredContent: { pid: 417, windows: [{ window_id: 12 }], window_ready: true } },
      };
    }
    if (toolName === 'mcp__cua-driver__bring_to_front' && harness.frontFails) return { success: false, error: 'failed' };
    return { success: true, output: `Executed ${toolName}` };
  };
  const defs: Record<string, FakeToolEntry> = {};
  if (harness.cuaLaunchRegistered) {
    defs['mcp__cua-driver__bring_to_front'] = {
      name: 'mcp__cua-driver__bring_to_front', description: 'Activate a window',
      requiresPermission: true, permissionLevel: 'write', outputSchema: { type: 'string' },
      inputSchema: {
        type: 'object', properties: { pid: { type: 'integer' }, window_id: { type: 'integer' } }, required: ['pid'],
      },
      execute: execute('mcp__cua-driver__bring_to_front'),
    };
    defs['mcp__cua-driver__launch_app'] = {
      name: 'mcp__cua-driver__launch_app',
      description: 'Launch an application via cua-driver',
      requiresPermission: true,
      permissionLevel: 'write',
      outputSchema: { type: 'string' },
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
      execute: execute('mcp__cua-driver__launch_app'),
    };
  }
  if (harness.legacyComputerRegistered) {
    defs['computer_use'] = {
      name: 'computer_use',
      description: 'Computer use tool',
      requiresPermission: true,
      permissionLevel: 'write',
      outputSchema: { type: 'string' },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['open_application', 'click', 'type'] },
          targetApp: { type: 'string' },
        },
        required: ['action'],
      },
      execute: execute('computer_use'),
    };
  }
  if (harness.browserActionRegistered) {
    defs['browser_action'] = {
      name: 'browser_action',
      description: 'Browser action tool',
      requiresPermission: true,
      permissionLevel: 'write',
      outputSchema: { type: 'string' },
      inputSchema: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['navigate', 'click', 'type', 'fill_form'] },
          url: { type: 'string' },
          engine: { type: 'string' },
        },
        required: ['action'],
      },
      execute: execute('browser_action'),
    };
  }
  defs['mcp__cua-driver__click'] = {
    name: 'mcp__cua-driver__click',
    description: 'CUA click',
    requiresPermission: true,
    permissionLevel: 'write',
    outputSchema: { type: 'string' },
    inputSchema: { type: 'object', properties: { pid: { type: 'number' } } },
    execute: execute('mcp__cua-driver__click'),
  };
  return defs;
}

vi.mock('../../src/host/tools/dispatch/toolResolver', () => ({
  getToolResolver: () => ({
    getDefinition: (name: string) => makeToolDefinitions()[name],
    execute: async (name: string, params: Record<string, unknown>, context: unknown) => {
      const def = makeToolDefinitions()[name];
      if (!def) return { success: false, error: `Unknown tool: ${name}` };
      return def.execute(params, context as never);
    },
  }),
}));

vi.mock('../../src/host/mcp/mcpClient', () => ({ getMCPClient: () => ({ callTool: harness.listApps }) }));

vi.mock('../../src/host/model/providers/typesafeProvider', () => ({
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

vi.mock('../../src/host/telemetry/telemetryService', () => ({
  getTelemetryService: () => ({
    startSpan: (name: string, _kind: string, attributes: Record<string, unknown>) => {
      harness.spans.push({ name, attributes });
      return { spanId: `span-${harness.spans.length}` };
    },
    endSpan: () => undefined,
  }),
}));

vi.mock('../../src/host/services/infra/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createLogger: () => ({
    info: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'info', msg, data }); },
    warn: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'warn', msg, data }); },
    error: (msg: string, data?: Record<string, unknown>) => { harness.logs.push({ level: 'error', msg, data }); },
    debug: vi.fn(),
  }),
}));

vi.mock('../../src/host/services/core/configService', () => ({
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

vi.mock('../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getSession: async () => ({ workingDirectory: '/tmp/voice-early-test', messages: [] }),
    getSessionMetadata: () => undefined,
    addMessageToSession: vi.fn(async () => undefined),
    patchSessionMetadata: vi.fn(async () => true),
  }),
}));

vi.mock('../../src/host/services/roleAssets/roleAssetService', () => ({
  buildRoleContextBlock: vi.fn(async () => '<role/>'),
}));

vi.mock('../../src/host/services/planning/taskStore', () => ({
  getIncompleteTasks: () => [],
}));

vi.mock('../../src/host/session/completionSummaryService', () => ({
  readLatestCompletionSummaryRecord: vi.fn(async () => null),
}));

vi.mock('../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyVoiceWorkSettled: vi.fn() },
}));

vi.mock('../../src/host/agent/agentRegistry', () => ({
  resolveAgent: () => undefined,
}));

vi.mock('../../src/host/connectors', () => ({
  getConnectorRegistry: () => ({ get: () => undefined }),
}));

vi.mock('../../src/host/services/voice/qwenOmniTransport', () => ({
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

vi.mock('../../src/host/services/voice/voiceprintService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/services/voice/voiceprintService')>();
  return {
    ...actual,
    prepareVoiceprintForCall: () => ({
      withholdContinuity: false,
      activate: () => undefined,
      initialState: () => ({
        tracker: harness.customTracker ?? (harness.speakerTrackerEnabled
          ? {
              feed: vi.fn(),
              onSpeechStopped: vi.fn(async (candidateId: string) => {
                const next = harness.speakerPostStopVerdicts.get(candidateId);
                if (next) harness.speakerVerdicts.set(candidateId, next);
              }),
              admitCandidate: vi.fn(),
              verdictFor: (candidateId: string) => harness.speakerVerdicts.get(candidateId) ?? 'match',
              isOwnerRecognized: () => true,
              collectOwnerSamples: () => [],
            }
          : null),
        embedder: null,
        pendingActivation: harness.pendingVoiceprintActivation,
        heldContinuity: null,
      }),
    }),
  };
});

vi.mock('../../src/host/services/voice/voiceCallHooks', () => ({
  emitVoiceCallHook: vi.fn(),
  markSessionHadLiveVoice: vi.fn(),
}));

vi.mock('../../src/host/services/voice/voiceUsageLedger', () => ({
  addTokenUsage: (a: unknown) => a,
  recordVoiceCall: vi.fn(async () => undefined),
}));

vi.mock('../../src/host/services/voice/voiceContextAssembler', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/services/voice/voiceContextAssembler')>();
  return {
    ...actual,
    loadVoiceContinuity: vi.fn(async () => null),
  };
});

vi.mock('../../src/host/services/voice/voiceMemoryContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/services/voice/voiceMemoryContext')>();
  return {
    ...actual,
    loadVoiceMemoryContext: vi.fn(async () => null),
  };
});

vi.mock('../../src/host/services/voice/voiceUserProfile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/host/services/voice/voiceUserProfile')>();
  return {
    ...actual,
    loadVoiceUserProfile: vi.fn(async () => ''),
  };
});

vi.mock('../../src/host/services/voice/voiceVocabulary', () => ({
  buildVocabularyBlock: () => '',
}));

function emitAgent(sessionId: string, event: AgentEvent, taskId?: string) {
  for (const observer of harness.observers) observer(sessionId, event, taskId);
}

function emitTask(type: string, sessionId: string, data?: unknown) {
  for (const listener of harness.listeners) {
    listener({ type, sessionId, data: (data ?? {}) as Record<string, unknown> });
  }
}

vi.mock('../../src/host/task', () => ({
  getTaskManager: () => ({
    on: (_event: string, listener: (event: FakeTaskEvent) => void) => harness.listeners.add(listener),
    off: (_event: string, listener: (event: FakeTaskEvent) => void) => harness.listeners.delete(listener),
    observeAgentEvents: (observer: Observer) => {
      harness.observers.add(observer);
      return () => harness.observers.delete(observer);
    },
    getSessionState: () => ({ status: 'idle' }),
    startBackgroundTask: harness.startBackgroundTask,
    cancelBackgroundTask: (taskId: string) => {
      harness.cancelIds.push(taskId);
      return cancelBackgroundRun(harness.backgroundRuns as never, taskId);
    },
    executeBoundedBackgroundTool: (input: BoundedBackgroundToolInput) =>
      runBoundedBackgroundTool({
        backgroundRuns: harness.backgroundRuns as never,
        createOrchestrator: (sessionId, eventKey) => {
          const pendingForRun: Array<(result: PermissionAskResult) => void> = [];
          return {
            getWorkingDirectory: () => '/tmp/voice-early-test',
            cancel: async () => {
              while (pendingForRun.length > 0) {
                const resolve = pendingForRun.shift();
                resolve?.({ approved: false, denialSource: 'cancelled' });
              }
            },
            requestInteractiveToolPermission: async (req: { tool: string; details?: Record<string, unknown> }) => {
              const requestId = `perm-${++harness.permissionRequestSeq}`;
              harness.permissionRequests.push({ tool: req.tool, details: req.details, requestId });
              emitAgent(sessionId, {
                type: 'permission_request',
                data: {
                  id: requestId,
                  type: 'tool',
                  tool: req.tool,
                  description: req.tool,
                  details: req.details ?? {},
                } as never,
              }, eventKey);
              if (harness.permissionBehavior === 'allow') {
                return { approved: true, approvalSource: 'user' };
              }
              if (harness.permissionBehavior === 'deny') {
                return { approved: false, denialSource: 'user' };
              }
              return new Promise<PermissionAskResult>((resolve) => {
                pendingForRun.push(resolve);
                harness.pendingPermissionResolvers.push(resolve);
              });
            },
          } as never;
        },
        emitEvent: (type, sessionId, data) => emitTask(type, sessionId, data),
        emitAgentEvent: async (sessionId, event, eventKey) => {
          emitAgent(sessionId, event, eventKey);
        },
        release: (taskId) => {
          harness.backgroundRuns.delete(taskId);
        },
      }, input),
  }),
}));

await import('../../src/host/tools/toolExecutor');
const { attachVoiceClient, endActiveVoiceSession } = await import('../../src/host/services/voice/voiceSessionService');
const { createSpeakerIdentityTracker } = await import('../../src/host/services/voice/speakerIdentity');
const { detectEarlyFirstStepRetraction, judgeVoiceEarlyFirstStepWithJev } = await import('../../src/host/services/voice/voiceEarlyFirstStepJev');
const { dispatchVoiceIntent, noteVoiceSpeechStopped } = await import('../../src/host/services/voice/voiceAgentCoordinator');
const { assertAllowedBoundedEarlyToolCall } = await import('../../src/host/services/voice/voiceEarlyFirstStepPolicy');
const { voiceEarlyFirstStepJudgeReady } = await import('../../src/host/services/voice/voiceEarlyFirstStepJev');
const { judgeVoiceInterruptWithJev, voiceInterruptJudgeReady } = await import('../../src/host/services/voice/voiceInterruptJev');
const { bindAppGrantDatabase, mintAppGrantSession, mintAppGrantStanding, revokeAppSessionGrant, revokeAppGrant } = await import('../../src/host/permissions/appGrantStore');
const { revokeTool24hGrant } = await import('../../src/host/permissions/toolGrantStore');

const grantDb = new Database(':memory:');
applyAppGrantsSchema(grantDb, { info: () => undefined, warn: () => undefined, debug: () => undefined, error: () => undefined } as never);
bindAppGrantDatabase(grantDb, true);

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

const EPOCH = 1_800_000_000_000;
const SESSION_ID = 'session-early-1';

function firstActionSpans() {
  return harness.spans.filter((s) => s.attributes['voice_work.phase'] === 'first_cua_action');
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
}

describe('Voice early first-step open (production path)', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(EPOCH);
    delete process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP;
    delete process.env.CODE_AGENT_JEV_VOICE_INTERRUPT;
    harness.spans.length = 0;
    harness.logs.length = 0;
    harness.toolCalls.length = 0;
    harness.permissionRequests.length = 0;
    harness.pendingPermissionResolvers.length = 0;
    harness.jevCalls.length = 0;
    harness.jevResponder = null;
    harness.jevRouteAvailable = true;
    harness.permissionBehavior = 'deny';
    harness.launch = null;
    harness.frontFails = false;
    harness.listApps.mockReset().mockImplementation(async (_id, _server, tool) => ({
      success: tool === 'list_apps', metadata: { mcpStructuredContent: { apps: [{ pid: 417, name: 'Calculator', bundle_id: 'com.apple.calculator' }] } },
    }));
    harness.toolExecutionDelayMs = 80;
    harness.cuaLaunchRegistered = true;
    harness.legacyComputerRegistered = true;
    harness.browserActionRegistered = true;
    harness.speakerVerdicts.clear();
    harness.speakerPostStopVerdicts.clear();
    harness.speakerTrackerEnabled = true;
    harness.customTracker = null;
    harness.pendingVoiceprintActivation = false;
    harness.cancelIds.length = 0;
    harness.backgroundRuns.clear();
    harness.startBackgroundTask.mockClear();
    harness.upstreamRespond.mockClear();
    harness.upstreamInjectItem.mockClear();
    harness.upstreamInjectWithAck.mockClear();
    harness.upstreamInterrupt.mockClear();
    harness.upstreamResponding = false;
    harness.permissionRequestSeq = 0;
    revokeAppSessionGrant(SESSION_ID, 'name:calculator');
    revokeAppSessionGrant(SESSION_ID, 'name:notes');
    revokeAppSessionGrant(SESSION_ID, 'name:calendar');
    revokeAppSessionGrant(SESSION_ID, 'name:textedit');
    revokeAppGrant('name:calculator');
    revokeAppGrant('name:notes');
    revokeAppGrant('name:calendar');
    revokeTool24hGrant('browser_action', null);
  });

  afterEach(async () => {
    const ending = endActiveVoiceSession();
    await vi.advanceTimersByTimeAsync(2_000);
    await ending;
    revokeAppSessionGrant(SESSION_ID, 'name:calculator');
    revokeAppSessionGrant(SESSION_ID, 'name:notes');
    revokeAppSessionGrant(SESSION_ID, 'name:calendar');
    revokeAppSessionGrant(SESSION_ID, 'name:textedit');
    revokeAppGrant('name:calculator');
    revokeAppGrant('name:notes');
    revokeAppGrant('name:calendar');
    revokeTool24hGrant('browser_action', null);
    delete process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP;
    delete process.env.CODE_AGENT_JEV_VOICE_INTERRUPT;
    vi.useRealTimers();
  });

  async function startCall() {
    const ws = new FakeWs();
    await attachVoiceClient(ws as unknown as WsSocket, SESSION_ID);
    expect(harness.lastOnEvent).not.toBeNull();
    return { ws, onEvent: harness.lastOnEvent!, onToolCall: harness.lastOnToolCall! };
  }

  registerEarlyForegroundCases(harness, startCall, () => mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH), endActiveVoiceSession);
  registerEarlyPartialReplayCases(harness, startCall, name => mintAppGrantSession(SESSION_ID, { name }, EPOCH));
  registerAppStopCases(harness, startCall, name => mintAppGrantSession(SESSION_ID, { name }, EPOCH));
  registerVoiceWebOpenCases(harness, startCall);
  it('opens a named app before speech end, buffers timing until matching speech stop, and emits negative latency once', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();

    onEvent({ type: 'speech.started', candidateId: 'utt-app-1' });
    vi.advanceTimersByTime(400);
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-app-1', itemId: 'turn-app-1' });
    await flushMicrotasks();

    // Advance past the 80ms simulated launch duration while user is STILL speaking.
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();

    expect(harness.toolCalls).toHaveLength(1);
    expect(harness.toolCalls[0]).toMatchObject({
      toolName: 'mcp__cua-driver__launch_app',
      params: { name: 'Calculator' },
    });
    const stepStart = harness.toolCalls[0].startedAt;
    const stepEnd = harness.toolCalls[0].endedAt;

    // Separate Jev question used (NOT speech_kind).
    expect(harness.jevCalls).toHaveLength(1);
    expect(Object.keys(harness.jevCalls[0].questions).sort()).toEqual([
      'early_first_step_confident',
      'early_first_step_kind',
      'early_first_step_target',
    ]);

    // Buffered before speech end: zero first_cua_action spans yet.
    expect(firstActionSpans()).toHaveLength(0);

    // Speech ends AFTER open completed.
    vi.advanceTimersByTime(720);
    const speechStoppedAt = Date.now();
    expect(stepStart).toBeLessThan(speechStoppedAt);
    expect(stepEnd).toBeLessThan(speechStoppedAt);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-app-1', durationMs: 1200 });
    await flushMicrotasks();

    // Duplicate late speech stop must NOT emit a second record.
    onEvent({ type: 'speech.stopped', candidateId: 'utt-app-1', durationMs: 1200 });

    const timed = firstActionSpans();
    expect(timed).toHaveLength(1);
    const attrs = timed[0].attributes;
    expect(attrs['voice_work.turn_id']).toBe('turn-app-1');
    expect(attrs['voice_work.speech_stopped_at']).toBe(speechStoppedAt);
    expect(attrs['voice_work.first_cua_at']).toBe(stepStart);
    expect(Number(attrs['voice_work.speech_to_first_action_ms'])).toBe(stepStart - speechStoppedAt);
    expect(Number(attrs['voice_work.speech_to_first_action_ms'])).toBeLessThan(0);
    expect(Number(attrs['voice_work.speech_to_dispatch_ms'])).toBeLessThan(0);
    expect(attrs['voice_work.act_ms']).toBe(stepEnd - stepStart);
    expect(attrs['voice_work.first_action']).toBe('launch_app');

    // Privacy: target app name never leaks into telemetry.
    expect(JSON.stringify(attrs)).not.toContain('Calculator');
    if (process.env.VOICE_EARLY_TRACE === '1') {
      process.stdout.write(`TRACE_EARLY_APP=${JSON.stringify({ workItemId: attrs['voice_work.work_item_id'], turnId: attrs['voice_work.turn_id'], utteranceId: 'utt-app-1', toolName: harness.toolCalls[0].toolName, stepStart, stepEnd, speechStoppedAt, telemetry: attrs })}\n`);
    }
  });

  it('opens an explicit web destination before speech end when completion finishes after speech end', async () => {
    harness.permissionBehavior = 'allow';
    harness.toolExecutionDelayMs = 600;
    const { onEvent } = await startCall();

    onEvent({ type: 'speech.started', candidateId: 'utt-web-1' });
    vi.advanceTimersByTime(300);
    onEvent({
      type: 'user.transcript',
      text: 'Open https://docs.example.com/pricing and show me the plans',
      done: false,
      candidateId: 'utt-web-1',
      itemId: 'turn-web-1',
    });
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();

    // Navigation started at EPOCH + 300; speech stops at EPOCH + 650 BEFORE navigation finishes (EPOCH + 900).
    await vi.advanceTimersByTimeAsync(350);
    const speechStoppedAt = Date.now();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-web-1', durationMs: 650 });
    await flushMicrotasks();

    expect(firstActionSpans()).toHaveLength(0);

    // Navigation completes at EPOCH + 900 (250ms after speech end).
    await vi.advanceTimersByTimeAsync(250);
    await flushMicrotasks();

    expect(harness.toolCalls).toHaveLength(1);
    expect(harness.toolCalls[0]).toMatchObject({
      toolName: 'browser_action',
      params: { action: 'navigate', url: 'https://docs.example.com/pricing', engine: 'managed' },
    });
    const timed = firstActionSpans();
    expect(timed).toHaveLength(1);
    const attrs = timed[0].attributes;
    expect(attrs['voice_work.turn_id']).toBe('turn-web-1');
    expect(attrs['voice_work.first_action']).toBe('navigate');
    expect(Number(attrs['voice_work.speech_to_first_action_ms'])).toBe(harness.toolCalls[0].startedAt - speechStoppedAt);
    expect(Number(attrs['voice_work.speech_to_first_action_ms'])).toBeLessThan(0);
    expect(attrs['voice_work.act_ms']).toBe(600);
    expect(JSON.stringify(attrs)).not.toContain('example.com');
    if (process.env.VOICE_EARLY_TRACE === '1') {
      process.stdout.write(`TRACE_EARLY_WEB=${JSON.stringify({ workItemId: attrs['voice_work.work_item_id'], turnId: attrs['voice_work.turn_id'], utteranceId: 'utt-web-1', toolName: harness.toolCalls[0].toolName, stepStart: harness.toolCalls[0].startedAt, stepEnd: harness.toolCalls[0].endedAt, speechStoppedAt, telemetry: attrs })}\n`);
    }
  });

  it('preserves ordinary post-speech timing and never borrows speech end from another utterance', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();

    // Utterance A starts & completes early open, buffered waiting for utt-A's own speech stop.
    onEvent({ type: 'speech.started', candidateId: 'utt-A' });
    vi.advanceTimersByTime(200);
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-A', itemId: 'turn-A' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(1);
    expect(firstActionSpans()).toHaveLength(0);

    // Utterance B stops speaking — MUST NOT flush utt-A's buffered clock!
    vi.advanceTimersByTime(300);
    const bSpeechStop = Date.now();
    noteVoiceSpeechStopped(bSpeechStop, 'utt-B');
    expect(firstActionSpans()).toHaveLength(0);

    // Now utt-A's own speech stop arrives -> flushes utt-A with utt-A's timestamp (NOT utt-B's).
    vi.advanceTimersByTime(400);
    const aSpeechStop = Date.now();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-A', durationMs: 980 });
    await flushMicrotasks();
    expect(firstActionSpans()).toHaveLength(1);
    expect(firstActionSpans()[0].attributes['voice_work.speech_stopped_at']).toBe(aSpeechStop);
    expect(Number(firstActionSpans()[0].attributes['voice_work.speech_to_first_action_ms'])).toBeLessThan(0);

    // Ordinary post-speech dispatch still records positive latency and observation timing.
    vi.advanceTimersByTime(100);
    const postSpeechStop = Date.now();
    noteVoiceSpeechStopped(postSpeechStop, 'utt-post');
    vi.advanceTimersByTime(25);
    await dispatchVoiceIntent({ kind: 'delegate_task', title: 'Ordinary task', prompt: 'Do ordinary work', laneKey: 'desk', utteranceId: 'utt-post' });
    const [[postWorkId]] = harness.startBackgroundTask.mock.calls;
    vi.advanceTimersByTime(50);
    emitAgent(SESSION_ID, { type: 'tool_call_start', data: { id: 'obs-1', name: 'mcp__cua-driver__screenshot', arguments: {} } }, postWorkId);
    vi.advanceTimersByTime(40);
    emitAgent(SESSION_ID, { type: 'tool_call_end', data: { toolCallId: 'obs-1', success: true, output: 'ok' } }, postWorkId);
    vi.advanceTimersByTime(30);
    emitAgent(SESSION_ID, { type: 'tool_call_start', data: { id: 'act-1', name: 'mcp__cua-driver__click', arguments: {} } }, postWorkId);
    vi.advanceTimersByTime(12);
    emitAgent(SESSION_ID, { type: 'tool_call_end', data: { toolCallId: 'act-1', success: true, output: 'ok' } }, postWorkId);

    const postSpans = firstActionSpans().filter((s) => s.attributes['voice_work.work_item_id'] === postWorkId);
    expect(postSpans).toHaveLength(1);
    expect(postSpans[0].attributes).toMatchObject({
      'voice_work.speech_stopped_at': postSpeechStop,
      'voice_work.speech_to_dispatch_ms': 25,
      'voice_work.speech_to_first_action_ms': 145,
      'voice_work.observe_ms': 40,
      'voice_work.think_ms': 105,
      'voice_work.act_ms': 12,
      'voice_work.first_action': 'click',
    });
    if (process.env.VOICE_EARLY_TRACE === '1') {
      process.stdout.write(`TRACE_POST_SPEECH=${JSON.stringify({ workItemId: postWorkId, speechStoppedAt: postSpeechStop, telemetry: postSpans[0].attributes })}\n`);
    }
  });

  it('executes zero early actions for ambiguous, unrelated, wrong-speaker, denied-app, bad-scheme, judge-unavailable/weak/malformed/timeout, and non-open requests', async () => {
    harness.permissionBehavior = 'allow';
    const { onEvent } = await startCall();

    const cases: Array<{ id: string; text: string; setup?: () => void }> = [
      { id: 'u-ambig', text: 'Open something for my notes' },
      { id: 'u-multi', text: 'Open Calculator or Notes' },
      { id: 'u-unrel', text: 'What is the weather in Tokyo today?' },
      { id: 'u-nonopen', text: 'Click the submit button and type hello' },
      {
        id: 'u-speaker',
        text: 'Open Calculator',
        setup: () => { harness.speakerVerdicts.set('u-speaker', 'mismatch'); },
      },
      { id: 'u-denied-app', text: 'Open Terminal' },
      { id: 'u-bad-scheme-js', text: 'Open javascript:alert(1)' },
      { id: 'u-bad-scheme-file', text: 'Open file:///etc/passwd' },
      {
        id: 'u-no-judge',
        text: 'Open Calculator',
        setup: () => { harness.jevRouteAvailable = false; },
      },
      {
        id: 'u-timeout',
        text: 'Open Calculator',
        setup: () => {
          harness.jevRouteAvailable = true;
          harness.jevResponder = async () => {
            const err = new Error('timeout') as Error & { code: string };
            err.code = 'TYPESAFE_TIMEOUT';
            throw err;
          };
        },
      },
      {
        id: 'u-malformed',
        text: 'Open Calculator',
        setup: () => {
          harness.jevResponder = async () => ({ early_first_step_kind: { choice: 'open_app', confidence: Number.NaN } });
        },
      },
      {
        id: 'u-weak',
        text: 'Open Calculator',
        setup: () => {
          harness.jevResponder = async () => ({
            early_first_step_kind: { choice: 'open_app', confidence: 0.4 },
            early_first_step_target: { choice: 'app_1', confidence: 0.9 },
            early_first_step_confident: { noul: 0.5 },
          });
        },
      },
      {
        id: 'u-weak-target',
        text: 'Open Calculator',
        setup: () => {
          harness.jevResponder = async () => ({
            early_first_step_kind: { choice: 'open_app', confidence: 0.98 },
            early_first_step_target: { choice: 'app_1', confidence: 0.45 },
            early_first_step_confident: { noul: 0.95 },
          });
        },
      },
    ];

    for (const testCase of cases) {
      harness.jevRouteAvailable = true;
      harness.jevResponder = null;
      testCase.setup?.();
      onEvent({ type: 'speech.started', candidateId: testCase.id });
      onEvent({ type: 'user.transcript', text: testCase.text, done: false, candidateId: testCase.id });
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(120);
      await flushMicrotasks();
    }

    expect(harness.toolCalls).toHaveLength(0);
    expect(firstActionSpans()).toHaveLength(0);

    // Executor-level action boundary rejects click, type, fill_form, and shell tools.
    expect(assertAllowedBoundedEarlyToolCall('mcp__cua-driver__click', { pid: 123 }).ok).toBe(false);
    expect(assertAllowedBoundedEarlyToolCall('mcp__cua-driver__type_text', { pid: 123, text: 'hi' }).ok).toBe(false);
    expect(assertAllowedBoundedEarlyToolCall('computer_use', { action: 'click', targetApp: 'Calculator' }).ok).toBe(false);
    expect(assertAllowedBoundedEarlyToolCall('browser_action', { action: 'fill_form', selector: '#f' }).ok).toBe(false);
    expect(assertAllowedBoundedEarlyToolCall('browser_action', { action: 'click', selector: '#submit' }).ok).toBe(false);
    expect(assertAllowedBoundedEarlyToolCall('Bash', { command: 'open -a Calculator' }).ok).toBe(false);
  });

  it('enforces real permission grants at the ToolExecutor boundary: denial/stale execute zero actions, pending approval is never treated as completed', async () => {
    const { onEvent } = await startCall();

    // 1. Denied approval: no grant, permission handler denies -> 0 tool executions, 0 timed spans.
    harness.permissionBehavior = 'deny';
    onEvent({ type: 'speech.started', candidateId: 'utt-deny' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-deny' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks();
    expect(harness.permissionRequests).toHaveLength(1);
    expect(harness.permissionRequests[0].tool).toBe('mcp__cua-driver__launch_app');
    expect(harness.toolCalls).toHaveLength(0);
    expect(firstActionSpans()).toHaveLength(0);

    // 2. Stale/expired standing grant -> NOT honored, asks permission again, denies -> 0 tool executions.
    mintAppGrantStanding({ name: 'Notes' }, EPOCH - 10_000, EPOCH - 1_000);
    onEvent({ type: 'speech.started', candidateId: 'utt-stale-grant' });
    onEvent({ type: 'user.transcript', text: 'Open Notes', done: false, candidateId: 'utt-stale-grant' });
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks();
    expect(harness.permissionRequests).toHaveLength(2);
    expect(harness.toolCalls).toHaveLength(0);

    // 3. Pending approval -> NOT interpreted as completed; final delegate sees waiting-for-approval.
    harness.permissionBehavior = 'pending';
    onEvent({ type: 'speech.started', candidateId: 'utt-pending' });
    onEvent({ type: 'user.transcript', text: 'Open Calendar', done: false, candidateId: 'utt-pending' });
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(harness.permissionRequests).toHaveLength(3);
    expect(harness.toolCalls).toHaveLength(0);

    const delegateReply = await dispatchVoiceIntent({
      kind: 'delegate_task',
      title: 'Open Calendar',
      prompt: 'Open Calendar',
      utteranceId: 'utt-pending',
    });
    expect(delegateReply.toLowerCase()).toContain('waiting for approval');
    expect(delegateReply.toLowerCase()).not.toContain('already open');
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();

    // Retracting while approval is pending cancels it and stays cancelled even if resolved later.
    onEvent({ type: 'user.transcript', text: 'Open Calendar, actually, stop', done: false, candidateId: 'utt-pending' });
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(0);
  });

  it('deduplicates repeated partials, retries, and matching final delegate so the open executes once', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent, onToolCall } = await startCall();

    onEvent({ type: 'speech.started', candidateId: 'utt-dedup' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-dedup', itemId: 'turn-dedup' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();

    // Repeated partial delta for same utterance
    onEvent({ type: 'user.transcript', text: 'Open Calculator, I want to check these figures', done: false, candidateId: 'utt-dedup', itemId: 'turn-dedup' });
    await flushMicrotasks();

    // Direct retry of same early intent
    const retryResult = await dispatchVoiceIntent({
      kind: 'early_first_step',
      utteranceId: 'utt-dedup',
      turnId: 'turn-dedup',
      action: { kind: 'open_application', targetApp: 'Calculator' },
      transcript: 'Open Calculator',
    });
    expect(retryResult).toBe('EARLY_FIRST_STEP_ALREADY_COMPLETED');

    // Speech ends and matching final delegate_task arrives
    onEvent({ type: 'speech.stopped', candidateId: 'utt-dedup', durationMs: 500 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator, I want to check these figures.', done: true, candidateId: 'utt-dedup', itemId: 'turn-dedup' });
    const delegateOutput = await onToolCall({
      callId: 'call-1',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Open Calculator',
        short_name: '打开计算',
        lane_key: 'calc',
        submission_key: 'sub-1',
        prompt: 'Open Calculator so the user can check these figures',
      }),
      origin: 'function_call',
    });

    expect(delegateOutput).toContain('Calculator is already open.');
    expect(harness.toolCalls).toHaveLength(1);
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();
  });

  it('leaves a completed open alone on retraction, acknowledges once in plain language, and takes no further move in that turn', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();

    onEvent({ type: 'speech.started', candidateId: 'utt-retract' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-retract', itemId: 'turn-retract' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(1);

    // User retracts mid-sentence: "Actually, stop"
    onEvent({ type: 'user.transcript', text: 'Open Calculator, actually, stop', done: false, candidateId: 'utt-retract', itemId: 'turn-retract' });
    await flushMicrotasks();

    // Speech stops and final transcript arrives with the retraction.
    onEvent({ type: 'speech.stopped', candidateId: 'utt-retract', durationMs: 900 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator, actually, stop.', done: true, candidateId: 'utt-retract', itemId: 'turn-retract' });
    await flushMicrotasks();

    // Window left open (no close call, no second open).
    expect(harness.toolCalls).toHaveLength(1);
    // Spoken acknowledgment emitted ONCE with "Calculator is already open. I'll stop here."
    const stopInjections = harness.upstreamInjectItem.mock.calls.filter(([text]) => String(text).includes("Calculator is already open. I'll stop here."));
    expect(stopInjections).toHaveLength(1);
    // No follow-on response or delegate in that turn.
    expect(harness.upstreamRespond).not.toHaveBeenCalled();
    const blockedDelegate = await dispatchVoiceIntent({
      kind: 'delegate_task',
      title: 'Follow-on work',
      prompt: 'Check figures in Calculator',
      utteranceId: 'utt-retract',
    });
    expect(blockedDelegate).toBe("Calculator is already open. I'll stop here.");
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();
  });

  it('ignores late judge completions after speech end and allows a second independent utterance to open the same target', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();

    // Late judge completion: Jev resolves AFTER speech.stopped for utt-late.
    let resolveLateJudge!: (answers: JevAnswers) => void;
    harness.jevResponder = () => new Promise<JevAnswers>((resolve) => { resolveLateJudge = resolve; });

    onEvent({ type: 'speech.started', candidateId: 'utt-late' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-late', itemId: 'turn-late' });
    await flushMicrotasks();
    expect(harness.jevCalls).toHaveLength(1);

    onEvent({ type: 'speech.stopped', candidateId: 'utt-late', durationMs: 500 });
    resolveLateJudge({
      early_first_step_kind: { choice: 'open_app', confidence: 0.96 },
      early_first_step_target: { choice: 'app_1', confidence: 0.96 },
      early_first_step_confident: { noul: 0.95 },
    });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks();

    // Late judge result MUST be ignored (zero opens).
    expect(harness.toolCalls).toHaveLength(0);

    // Second independent utterance opens Calculator cleanly!
    harness.jevResponder = null;
    onEvent({ type: 'speech.started', candidateId: 'utt-indep-1' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-indep-1', itemId: 'turn-indep-1' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-indep-1', durationMs: 600 });

    // Third independent utterance can ALSO open Calculator again (not suppressed by utt-indep-1!).
    onEvent({ type: 'speech.started', candidateId: 'utt-indep-2' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-indep-2', itemId: 'turn-indep-2' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-indep-2', durationMs: 600 });

    expect(harness.toolCalls).toHaveLength(2);
    expect(firstActionSpans()).toHaveLength(2);
  });

  it('toggles early first-step off independently via CODE_AGENT_VOICE_EARLY_FIRST_STEP=0 while keeping interruption judge active in both arms', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();

    // OFF arm: early first-step disabled, interruption judge stays ready and functional.
    process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP = '0';
    expect(voiceEarlyFirstStepJudgeReady()).toBe(false);
    expect(voiceInterruptJudgeReady()).toBe(true);

    onEvent({ type: 'speech.started', candidateId: 'utt-off' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-off' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(100);
    expect(harness.toolCalls).toHaveLength(0);

    // Interruption judge still works identically with unchanged speech_kind question.
    const interruptVerdictOff = await judgeVoiceInterruptWithJev({ text: 'Wait, stop', assistantSaying: 'Let me explain...' });
    expect(interruptVerdictOff).toBe('to_assistant');
    expect(Object.keys(harness.jevCalls.at(-1)!.questions)).toEqual(['speech_kind']);

    // ON arm: early first-step enabled, interruption judge still active.
    process.env.CODE_AGENT_VOICE_EARLY_FIRST_STEP = '1';
    expect(voiceEarlyFirstStepJudgeReady()).toBe(true);
    expect(voiceInterruptJudgeReady()).toBe(true);

    onEvent({ type: 'speech.started', candidateId: 'utt-on' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-on' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    expect(harness.toolCalls).toHaveLength(1);
    const interruptVerdictOn = await judgeVoiceInterruptWithJev({ text: 'Wait, stop', assistantSaying: 'Let me explain...' });
    expect(interruptVerdictOn).toBe('to_assistant');
  });

  it('supports computer_use open_application fallback, follow-up retraction, and rejects non-open actions inside the bounded executor', async () => {
    harness.cuaLaunchRegistered = false;
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();

    onEvent({ type: 'speech.started', candidateId: 'utt-cu-1' });
    vi.advanceTimersByTime(250);
    onEvent({ type: 'user.transcript', text: 'Open Calculator in the foreground', done: false, candidateId: 'utt-cu-1', itemId: 'turn-cu-1' });
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();

    vi.advanceTimersByTime(470);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-cu-1', durationMs: 800 });
    await flushMicrotasks();

    expect(harness.toolCalls).toHaveLength(1);
    expect(harness.toolCalls[0]).toMatchObject({
      toolName: 'computer_use',
      params: { action: 'open_application', targetApp: 'Calculator' },
    });
    const timed = firstActionSpans();
    expect(timed).toHaveLength(1);
    expect(timed[0].attributes['voice_work.first_action']).toBe('open_application');
    expect(Number(timed[0].attributes['voice_work.speech_to_first_action_ms'])).toBeLessThan(0);

    // Structured host log carries workItemId, turnId, actionStartedAt, actionEndedAt, speechStoppedAt, and negative latency.
    const timedLog = harness.logs.find((entry) => entry.msg === 'voice first step timed');
    expect(timedLog?.data).toMatchObject({
      workItemId: timed[0].attributes['voice_work.work_item_id'],
      utteranceId: 'utt-cu-1',
      turnId: 'turn-cu-1',
      firstAction: 'open_application',
      actionStartedAt: harness.toolCalls[0].startedAt,
      actionEndedAt: harness.toolCalls[0].endedAt,
      speechStoppedAt: timed[0].attributes['voice_work.speech_stopped_at'],
      speechToFirstActionMs: timed[0].attributes['voice_work.speech_to_first_action_ms'],
    });

    // Follow-up utterance "Actually, stop" leaves Calculator open and speaks "Calculator is already open. I'll stop here." once.
    onEvent({ type: 'speech.started', candidateId: 'utt-cu-stop' });
    onEvent({ type: 'user.transcript', text: 'Actually, stop', done: true, candidateId: 'utt-cu-stop' });
    await flushMicrotasks();
    const stops = harness.upstreamInjectItem.mock.calls.filter(([text]) => String(text).includes("Calculator is already open. I'll stop here."));
    expect(stops).toHaveLength(1);

    // Direct bounded executor boundary rejects click/type actions with zero tool executions.
    const rejectedClick = await runBoundedBackgroundTool({
      backgroundRuns: harness.backgroundRuns as never,
      createOrchestrator: () => { throw new Error('must not reach orchestrator'); },
      emitEvent: vi.fn(),
      emitAgentEvent: vi.fn(async () => undefined),
      release: vi.fn(),
    }, {
      taskId: 'bounded-reject-1',
      sessionId: SESSION_ID,
      toolName: 'mcp__cua-driver__click',
      params: { pid: 1 },
      validateToolCall: (t, p) => assertAllowedBoundedEarlyToolCall(t, p),
    });
    expect(rejectedClick.success).toBe(false);
    expect(rejectedClick.metadata?.code).toBe('EARLY_FIRST_STEP_ACTION_NOT_PERMITTED');
    expect(rejectedClick.metadata?.executionStarted).toBe(false);
    expect(harness.toolCalls).toHaveLength(1);
  });

  it('defers early open on a granted target under realistic unknown-to-mismatch speaker timing', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();

    // Realistic voiceprint timing: verdict is 'unknown' while speaking, and only becomes
    // 'mismatch' after speech.stopped runs the embedding check.
    harness.speakerVerdicts.set('utt-unknown-mismatch', 'unknown');
    harness.speakerPostStopVerdicts.set('utt-unknown-mismatch', 'mismatch');

    onEvent({ type: 'speech.started', candidateId: 'utt-unknown-mismatch' });
    vi.advanceTimersByTime(300);
    onEvent({
      type: 'user.transcript',
      text: 'Open Calculator',
      done: false,
      candidateId: 'utt-unknown-mismatch',
      itemId: 'turn-unknown-mismatch',
    });
    await vi.advanceTimersByTimeAsync(120);
    await flushMicrotasks();

    // Unknown speaker MUST defer to full turn even when Calculator already has a live session grant.
    expect(harness.jevCalls).toHaveLength(0);
    expect(harness.toolCalls).toHaveLength(0);

    // Speech stops -> tracker computes 'mismatch'; still zero early opens.
    onEvent({ type: 'speech.stopped', candidateId: 'utt-unknown-mismatch', durationMs: 420 });
    await flushMicrotasks();
    expect(harness.speakerVerdicts.get('utt-unknown-mismatch')).toBe('mismatch');
    expect(harness.toolCalls).toHaveLength(0);
    expect(firstActionSpans()).toHaveLength(0);
  });

  it('invalidates a delayed positive verdict across an ambiguous update and cancels pending approval on cue-less rewrite even with late approval', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent } = await startCall();

    // 1) Delayed positive answer across "Open Calculator" -> "Open Calculator or Notes".
    let resolveDelayedJudge!: (answers: JevAnswers) => void;
    harness.jevResponder = () => new Promise<JevAnswers>((resolve) => { resolveDelayedJudge = resolve; });

    onEvent({ type: 'speech.started', candidateId: 'utt-ambig-race' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-ambig-race' });
    await flushMicrotasks();
    expect(harness.jevCalls).toHaveLength(1);

    // Later partial introduces ambiguity while retaining "Calculator".
    onEvent({ type: 'user.transcript', text: 'Open Calculator or Notes', done: false, candidateId: 'utt-ambig-race' });
    await flushMicrotasks();

    // Stale positive answer for Calculator arrives -> MUST be invalidated (zero opens).
    resolveDelayedJudge({
      early_first_step_kind: { choice: 'open_app', confidence: 0.96 },
      early_first_step_target: { choice: 'app_1', confidence: 0.96 },
      early_first_step_confident: { noul: 0.95 },
    });
    await vi.advanceTimersByTimeAsync(120);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(0);

    // 2) Pending approval on "Open Calendar" directly rewritten to "Open Notes" (no cue words),
    //    followed by a LATE approval delivery -> MUST execute zero obsolete opens!
    harness.jevResponder = null;
    harness.permissionBehavior = 'pending';
    onEvent({ type: 'speech.started', candidateId: 'utt-rewrite-pending' });
    onEvent({ type: 'user.transcript', text: 'Open Calendar', done: false, candidateId: 'utt-rewrite-pending' });
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(harness.permissionRequests).toHaveLength(1);
    const pendingResolversBefore = [...harness.pendingPermissionResolvers];
    expect(pendingResolversBefore).toHaveLength(1);

    // Direct target rewrite with NO cue words ("Open Notes").
    onEvent({ type: 'user.transcript', text: 'Open Notes', done: false, candidateId: 'utt-rewrite-pending' });
    await flushMicrotasks();

    // Deliver a LATE positive approval to the superseded resolver.
    for (const resolve of pendingResolversBefore) {
      resolve({ approved: true, approvalSource: 'user' });
    }
    await vi.advanceTimersByTimeAsync(120);
    await flushMicrotasks();

    expect(harness.toolCalls).toEqual([]);
  });

  it('binds delayed final delegates via onToolCall to originating utterance A after utterance B starts and still allows independent B open', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent, onToolCall } = await startCall();

    // Utterance A opens Calculator early and finalizes.
    onEvent({ type: 'speech.started', candidateId: 'utt-orig-A' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-orig-A', itemId: 'turn-orig-A' });
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(1);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-orig-A', durationMs: 300 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-orig-A', itemId: 'turn-orig-A' });
    await flushMicrotasks();

    // Utterance B starts BEFORE A's delayed final delegate arrives via onToolCall!
    onEvent({ type: 'speech.started', candidateId: 'utt-next-B' });
    await flushMicrotasks();

    const delayedA = await onToolCall({
      callId: 'call-delayed-A',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Open Calculator',
        short_name: '打开计算',
        lane_key: 'calc-a',
        submission_key: 'sub-a',
        prompt: 'Open Calculator',
      }),
      origin: 'function_call',
    });
    expect(delayedA).toContain('Calculator is already open.');
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();
    expect(harness.toolCalls).toHaveLength(1);

    // Independent utterance B can still open Calculator!
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-next-B', itemId: 'turn-next-B' });
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-next-B', durationMs: 300 });
    expect(harness.toolCalls).toHaveLength(2);

    // Retracted utterance C: delayed delegate via onToolCall after utterance D starts stays blocked!
    onEvent({ type: 'speech.started', candidateId: 'utt-retract-C' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-retract-C', itemId: 'turn-retract-C' });
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    onEvent({ type: 'user.transcript', text: 'Open Calculator, actually, stop', done: false, candidateId: 'utt-retract-C', itemId: 'turn-retract-C' });
    onEvent({ type: 'speech.stopped', candidateId: 'utt-retract-C', durationMs: 400 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator, actually, stop.', done: true, candidateId: 'utt-retract-C', itemId: 'turn-retract-C' });
    await flushMicrotasks();

    onEvent({ type: 'speech.started', candidateId: 'utt-next-D' });
    const delayedC = await onToolCall({
      callId: 'call-delayed-C',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Follow-on C',
        short_name: '后续任务',
        lane_key: 'calc-c',
        submission_key: 'sub-c',
        prompt: 'Open Calculator and check 18% tax',
      }),
      origin: 'function_call',
    });
    expect(delayedC).toBe("Calculator is already open. I'll stop here.");
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();
  });

  it('preserves follow-on work after early open, treats retraction-with-new-target as replace, and cancels all pending early opens on stop', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    mintAppGrantSession(SESSION_ID, { name: 'Notes' }, EPOCH);
    const { onEvent, onToolCall } = await startCall();

    // 1) Follow-on work after early open ("打开计算器算一下 18% 的税") MUST NOT be dropped!
    onEvent({ type: 'speech.started', candidateId: 'utt-followon' });
    onEvent({ type: 'user.transcript', text: '打开计算器', done: false, candidateId: 'utt-followon' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(1);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-followon', durationMs: 500 });
    onEvent({ type: 'user.transcript', text: '打开计算器算一下 18% 的税', done: true, candidateId: 'utt-followon' });
    await flushMicrotasks();

    await onToolCall({
      callId: 'call-followon',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: '计算税额',
        short_name: '计算税额',
        lane_key: 'tax',
        submission_key: 'sub-tax',
        prompt: '打开计算器算一下 18% 的税',
      }),
      origin: 'function_call',
    });
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(1);

    // 2) "never mind, open Chrome" / "算了，打开计算器" is a REPLACE (not a full stop).
    //    Delayed obsolete delegates for the superseded target (Notes) MUST be blocked,
    //    while the corrected request (Chrome) and later independent turns proceed cleanly.
    harness.upstreamRespond.mockClear();
    onEvent({ type: 'speech.started', candidateId: 'utt-replace-cue' });
    onEvent({ type: 'user.transcript', text: 'Open Notes', done: false, candidateId: 'utt-replace-cue' });
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    const toolCallsAfterNotesEarly = harness.toolCalls.length;
    onEvent({ type: 'user.transcript', text: 'Open Notes, never mind, open Chrome', done: false, candidateId: 'utt-replace-cue' });
    onEvent({ type: 'speech.stopped', candidateId: 'utt-replace-cue', durationMs: 500 });
    onEvent({ type: 'user.transcript', text: 'Open Notes, never mind, open Chrome', done: true, candidateId: 'utt-replace-cue' });
    onEvent({ type: 'response.created', responseId: 'resp-replace-cue' });
    await flushMicrotasks();
    expect(harness.upstreamRespond).toHaveBeenCalled();

    const obsoleteNotesDelegate = await onToolCall({
      callId: 'call-obsolete-notes',
      responseId: 'resp-replace-cue',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Open Notes',
        short_name: '打开备忘',
        lane_key: 'notes-old',
        submission_key: 'sub-notes-old',
        prompt: 'Open Notes',
      }),
      origin: 'function_call',
    });
    expect(obsoleteNotesDelegate).toContain('replaced');
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(1);

    await onToolCall({
      callId: 'call-corrected-chrome',
      responseId: 'resp-replace-cue',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Open Chrome',
        short_name: '打开浏览器',
        lane_key: 'chrome-new',
        submission_key: 'sub-chrome-new',
        prompt: 'Open Notes, never mind, open Chrome',
      }),
      origin: 'function_call',
    });
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(2);

    // Later independent utterance can still open Notes cleanly.
    onEvent({ type: 'speech.started', candidateId: 'utt-indep-notes' });
    onEvent({ type: 'user.transcript', text: 'Open Notes', done: false, candidateId: 'utt-indep-notes' });
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-indep-notes', durationMs: 300 });
    expect(harness.toolCalls.length).toBe(toolCallsAfterNotesEarly + 1);

    // 3) Two concurrent pending early opens -> stop cancels BOTH (even with late approvals).
    harness.permissionBehavior = 'pending';
    onEvent({ type: 'speech.started', candidateId: 'utt-pend-1' });
    onEvent({ type: 'user.transcript', text: 'Open Safari', done: false, candidateId: 'utt-pend-1' });
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    onEvent({ type: 'speech.started', candidateId: 'utt-pend-2' });
    onEvent({ type: 'user.transcript', text: 'Open Preview', done: false, candidateId: 'utt-pend-2' });
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    const pendingBoth = [...harness.pendingPermissionResolvers];
    expect(pendingBoth.length).toBeGreaterThanOrEqual(2);

    const opensBeforeStop = harness.toolCalls.length;
    onEvent({ type: 'speech.started', candidateId: 'utt-stop-all' });
    onEvent({ type: 'user.transcript', text: 'Actually, stop', done: true, candidateId: 'utt-stop-all' });
    await flushMicrotasks();

    for (const resolve of pendingBoth) {
      resolve({ approved: true, approvalSource: 'user' });
    }
    await vi.advanceTimersByTimeAsync(120);
    await flushMicrotasks();
    expect(harness.toolCalls.length).toBe(opensBeforeStop);
  });

  it('verifies speaker pre-stop using the real SpeakerIdentityTracker with controlled audio/embeddings (no pre-seeded match) and fails closed while loading', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);

    // 1) Fail-closed during voiceprint startup window (pendingActivation=true, tracker=null).
    harness.speakerTrackerEnabled = false;
    harness.pendingVoiceprintActivation = true;
    const loadingCall = await startCall();
    loadingCall.onEvent({ type: 'speech.started', candidateId: 'utt-loading' });
    loadingCall.onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-loading' });
    await vi.advanceTimersByTimeAsync(120);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(0);
    const endLoading = endActiveVoiceSession();
    await vi.advanceTimersByTimeAsync(2_000);
    await endLoading;

    // 2) Real production createSpeakerIdentityTracker with enrolled owner embedding [1,0,0,0].
    const ownerVec = new Float32Array([1, 0, 0, 0]);
    const otherVec = new Float32Array([0, 1, 0, 0]);
    let nextEmbedding: Float32Array = ownerVec;
    const realTracker = createSpeakerIdentityTracker({
      ownerEmbeddings: [ownerVec],
      embed: async () => nextEmbedding,
    });
    harness.pendingVoiceprintActivation = false;
    harness.customTracker = realTracker;
    const { ws, onEvent } = await startCall();

    const makePcmChunk = (ms: number) => {
      const samples = Math.round((ms / 1_000) * 16_000);
      const buf = Buffer.alloc(samples * 2);
      for (let i = 0; i < samples; i++) buf.writeInt16LE(i % 2 === 0 ? 6000 : -6000, i * 2);
      return buf;
    };

    // 2a) Insufficient audio (< 600ms) -> real tracker returns 'unknown' -> zero early opens.
    onEvent({ type: 'speech.started', candidateId: 'utt-real-spk' });
    vi.advanceTimersByTime(200);
    ws.emit('message', makePcmChunk(200), true);
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-real-spk', itemId: 'turn-real-spk' });
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks();
    expect(realTracker.verdictFor('utt-real-spk')).toBe('unknown');
    expect(harness.toolCalls).toHaveLength(0);

    // 2b) Feed remaining audio (>= 600ms total) with owner embedding -> real pre-stop 'match' -> opens BEFORE speech.stopped!
    vi.advanceTimersByTime(500);
    ws.emit('message', makePcmChunk(600), true);
    onEvent({ type: 'user.transcript', text: 'Open Calculator, I want to check figures', done: false, candidateId: 'utt-real-spk', itemId: 'turn-real-spk' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    expect(realTracker.verdictFor('utt-real-spk')).toBe('match');
    expect(harness.toolCalls).toHaveLength(1);
    const stepStart = harness.toolCalls[0].startedAt;
    const stepEnd = harness.toolCalls[0].endedAt;

    vi.advanceTimersByTime(620);
    const speechStoppedAt = Date.now();
    expect(stepStart).toBeLessThan(speechStoppedAt);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-real-spk', durationMs: 1500 });
    await flushMicrotasks();

    const realSpans = firstActionSpans();
    expect(realSpans).toHaveLength(1);
    expect(Number(realSpans[0].attributes['voice_work.speech_to_first_action_ms'])).toBe(stepStart - speechStoppedAt);
    expect(Number(realSpans[0].attributes['voice_work.speech_to_first_action_ms'])).toBeLessThan(0);
    if (process.env.VOICE_EARLY_TRACE === '1') {
      process.stdout.write(`TRACE_REAL_TRACKER=${JSON.stringify({ workItemId: realSpans[0].attributes['voice_work.work_item_id'], turnId: 'turn-real-spk', stepStart, stepEnd, speechStoppedAt, telemetry: realSpans[0].attributes })}\n`);
    }

    // 2c) Wrong speaker embedding with >= 600ms audio -> real tracker returns 'mismatch' -> zero opens!
    nextEmbedding = otherVec;
    onEvent({ type: 'speech.started', candidateId: 'utt-real-wrong' });
    vi.advanceTimersByTime(700);
    ws.emit('message', makePcmChunk(700), true);
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-real-wrong' });
    await vi.advanceTimersByTimeAsync(100);
    await flushMicrotasks();
    expect(realTracker.verdictFor('utt-real-wrong')).toBe('mismatch');
    expect(harness.toolCalls).toHaveLength(1);
  });

  it('cancels pending approval when a substantive revision removes the target ("What time is it?") even with late approval', async () => {
    harness.permissionBehavior = 'pending';
    const { onEvent } = await startCall();

    onEvent({ type: 'speech.started', candidateId: 'utt-remove-target' });
    onEvent({ type: 'user.transcript', text: 'Open Calendar', done: false, candidateId: 'utt-remove-target' });
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(harness.permissionRequests).toHaveLength(1);
    const pendingResolvers = [...harness.pendingPermissionResolvers];
    expect(pendingResolvers).toHaveLength(1);

    // Target removed completely without any retraction cue words.
    onEvent({ type: 'user.transcript', text: 'What time is it?', done: false, candidateId: 'utt-remove-target' });
    await flushMicrotasks();

    // Deliver a late approval to the superseded resolver -> MUST execute zero opens!
    for (const resolve of pendingResolvers) {
      resolve({ approved: true, approvalSource: 'user' });
    }
    await vi.advanceTimersByTimeAsync(120);
    await flushMicrotasks();
    expect(harness.toolCalls).toEqual([]);
  });

  it.each(['before', 'after'])('binds delayed delegate for A with response.created %s B final, and preserves anchored non-retraction & follow-on work during pending approval', async (ack) => {
    mintAppGrantSession(SESSION_ID, { name: 'Calculator' }, EPOCH);
    const { onEvent, onToolCall } = await startCall();

    // Utterance A opens Calculator early, finalizes, and creates response resp-A.
    onEvent({ type: 'speech.started', candidateId: 'utt-final-A' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-final-A', itemId: 'turn-final-A' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(1);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-final-A', durationMs: 300 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: true, candidateId: 'utt-final-A', itemId: 'turn-final-A' });
    if (ack === 'before') onEvent({ type: 'response.created', responseId: 'resp-final-A' });

    // Utterance B starts AND FINALIZES with a different request BEFORE A's delayed delegate arrives!
    onEvent({ type: 'speech.started', candidateId: 'utt-final-B' });
    onEvent({ type: 'speech.stopped', candidateId: 'utt-final-B', durationMs: 250 });
    onEvent({ type: 'user.transcript', text: 'What is two plus two?', done: true, candidateId: 'utt-final-B', itemId: 'turn-final-B' });
    if (ack === 'after') onEvent({ type: 'response.created', responseId: 'resp-final-A' });
    onEvent({ type: 'response.created', responseId: 'resp-final-B' });

    // A's delayed delegate arrives with responseId='resp-final-A' -> bound to utt-final-A (deduplicated!).
    const delayedA = await onToolCall({
      callId: 'call-final-A',
      responseId: 'resp-final-A',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Open Calculator',
        short_name: '打开计算',
        lane_key: 'calc-final-a',
        submission_key: 'sub-final-a',
        prompt: 'Open Calculator',
      }),
      origin: 'function_call',
    });
    expect(delayedA).toContain('Calculator is already open.');
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();

    // Retracted A2 followed by finalized B2: A2's delayed delegate stays blocked while B3 stays independent!
    onEvent({ type: 'speech.started', candidateId: 'utt-ret-A2' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-ret-A2' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    onEvent({ type: 'user.transcript', text: 'Open Calculator, actually, stop', done: false, candidateId: 'utt-ret-A2' });
    onEvent({ type: 'speech.stopped', candidateId: 'utt-ret-A2', durationMs: 300 });
    onEvent({ type: 'user.transcript', text: 'Open Calculator, actually, stop.', done: true, candidateId: 'utt-ret-A2' });
    onEvent({ type: 'response.created', responseId: 'resp-ret-A2' });

    onEvent({ type: 'speech.started', candidateId: 'utt-fin-B2' });
    onEvent({ type: 'speech.stopped', candidateId: 'utt-fin-B2', durationMs: 250 });
    onEvent({ type: 'user.transcript', text: 'Tell me the time', done: true, candidateId: 'utt-fin-B2' });
    onEvent({ type: 'response.created', responseId: 'resp-fin-B2' });

    const delayedRetractedA2 = await onToolCall({
      callId: 'call-ret-A2',
      responseId: 'resp-ret-A2',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Follow-on A2',
        short_name: '后续任务',
        lane_key: 'calc-a2',
        submission_key: 'sub-a2',
        prompt: 'Open Calculator and compute 18% tax',
      }),
      origin: 'function_call',
    });
    expect(delayedRetractedA2).toBe("Calculator is already open. I'll stop here.");
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();

    // Independent utterance B3 still opens Calculator cleanly.
    onEvent({ type: 'speech.started', candidateId: 'utt-indep-B3' });
    onEvent({ type: 'user.transcript', text: 'Open Calculator', done: false, candidateId: 'utt-indep-B3' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(3);

    // Anchored retraction checks: non-retraction continuations must NOT be classified as stop.
    expect(detectEarlyFirstStepRetraction('打开计算器算了 18% 的税')).toBeNull();
    expect(detectEarlyFirstStepRetraction('打开备忘录，不要打开别的')).toBeNull();
    expect(detectEarlyFirstStepRetraction("Open Notes, don't open anything else")).toBeNull();

    // Follow-on delegate arriving while early open is STILL pending approval is NOT dropped.
    harness.permissionBehavior = 'pending';
    onEvent({ type: 'speech.started', candidateId: 'utt-pend-followon' });
    onEvent({ type: 'user.transcript', text: 'Open Calendar', done: false, candidateId: 'utt-pend-followon' });
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-pend-followon', durationMs: 400 });
    onEvent({ type: 'user.transcript', text: 'Open Calendar and list tomorrow events', done: true, candidateId: 'utt-pend-followon' });
    onEvent({ type: 'response.created', responseId: 'resp-pend-followon' });

    await onToolCall({
      callId: 'call-pend-followon',
      responseId: 'resp-pend-followon',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'List events',
        short_name: '查日程',
        lane_key: 'cal-events',
        submission_key: 'sub-cal-events',
        prompt: 'Open Calendar and list tomorrow events',
      }),
      origin: 'function_call',
    });
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Open Calendar', 'Open Calendar, cancel', "Open Calendar, cancel my three o'clock meeting"],
    ['打开日历', '打开日历，取消', '打开日历，取消下午三点的会'],
  ])('releases a provisional cancellation when %s continues into a meeting request', async (first, prefix, final) => {
    harness.permissionBehavior = 'allow';
    const { onEvent, onToolCall } = await startCall();
    const candidateId = 'utt-meeting';
    onEvent({ type: 'speech.started', candidateId });
    onEvent({ type: 'user.transcript', text: first, done: false, candidateId });
    await vi.advanceTimersByTimeAsync(100);
    expect(harness.toolCalls).toHaveLength(1);
    onEvent({ type: 'user.transcript', text: prefix, done: false, candidateId });
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId, durationMs: 600 });
    onEvent({ type: 'user.transcript', text: final, done: true, candidateId });
    await flushMicrotasks();
    expect.soft(harness.upstreamRespond).toHaveBeenCalledTimes(1);
    expect.soft(harness.upstreamInjectItem).not.toHaveBeenCalled();
    onEvent({ type: 'response.created', responseId: 'resp-meeting' });
    await onToolCall({
      callId: 'call-meeting', responseId: 'resp-meeting', name: 'delegate_task', origin: 'function_call',
      arguments: JSON.stringify({
        title: 'Cancel meeting', short_name: '取消会议', prompt: final,
        lane_key: 'meeting', submission_key: 'sub-meeting',
      }),
    });
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(harness.toolCalls).toHaveLength(1);
  });

  it.each(['pending', 'completed'] as const)('keeps %s Notes when Calendar is added', async (phase) => {
    harness.permissionBehavior = phase === 'pending' ? 'pending' : 'allow';
    const { onEvent, onToolCall } = await startCall();
    const candidateId = 'utt-both';
    const responseId = 'resp-both';
    const text = 'Open Notes and open Calendar';
    onEvent({ type: 'speech.started', candidateId });
    onEvent({ type: 'user.transcript', text: 'Open Notes', done: false, candidateId });
    await vi.advanceTimersByTimeAsync(100);
    const approve = harness.pendingPermissionResolvers[0];
    expect(harness.toolCalls).toHaveLength(phase === 'pending' ? 0 : 1);
    onEvent({ type: 'user.transcript', text, done: false, candidateId });
    await flushMicrotasks();
    onEvent({ type: 'speech.stopped', candidateId, durationMs: 600 });
    onEvent({ type: 'user.transcript', text, done: true, candidateId });
    await flushMicrotasks();
    onEvent({ type: 'response.created', responseId });
    const delegate = (key: string, prompt: string) => onToolCall({
      callId: 'call-' + key, responseId, name: 'delegate_task', origin: 'function_call',
      arguments: JSON.stringify({ title: prompt, short_name: key, prompt, lane_key: key, submission_key: 'sub-' + key }),
    });
    const notes = await delegate('notes', 'Open Notes');
    expect.soft(notes).toContain(phase === 'pending' ? 'waiting for approval' : 'already open.');
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();
    if (phase === 'pending') {
      approve({ approved: true, approvalSource: 'user' });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect.soft(harness.toolCalls).toHaveLength(1);
    await delegate('cal', 'Open Calendar');
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(1);
    await delegate('list', 'List recent documents in Notes');
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(2);
  });

  it('cancels pending Calendar on trailing stop ("Open Calendar, stop.") even after late approval', async () => {
    harness.permissionBehavior = 'pending';
    const { onEvent } = await startCall();

    onEvent({ type: 'speech.started', candidateId: 'utt-trail-pend' });
    onEvent({ type: 'user.transcript', text: 'Open Calendar', done: false, candidateId: 'utt-trail-pend' });
    await vi.advanceTimersByTimeAsync(0);
    await flushMicrotasks();
    expect(harness.permissionRequests).toHaveLength(1);
    const pendingResolvers = [...harness.pendingPermissionResolvers];
    expect(pendingResolvers).toHaveLength(1);

    onEvent({ type: 'user.transcript', text: 'Open Calendar, stop.', done: false, candidateId: 'utt-trail-pend' });
    onEvent({ type: 'speech.stopped', candidateId: 'utt-trail-pend', durationMs: 400 });
    onEvent({ type: 'user.transcript', text: 'Open Calendar, stop.', done: true, candidateId: 'utt-trail-pend' });
    await flushMicrotasks();

    // Deliver late approval -> MUST stay cancelled (zero opens).
    for (const resolve of pendingResolvers) {
      resolve({ approved: true, approvalSource: 'user' });
    }
    await vi.advanceTimersByTimeAsync(120);
    await flushMicrotasks();
    expect(harness.toolCalls).toEqual([]);
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();
  });

  it('leaves a completed Calendar open on trailing stop ("Open Calendar, stop.") with one acknowledgment and no further action', async () => {
    mintAppGrantSession(SESSION_ID, { name: 'Calendar' }, EPOCH);
    const { onEvent, onToolCall } = await startCall();

    onEvent({ type: 'speech.started', candidateId: 'utt-trail-done' });
    onEvent({ type: 'user.transcript', text: 'Open Calendar', done: false, candidateId: 'utt-trail-done' });
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(80);
    await flushMicrotasks();
    expect(harness.toolCalls).toHaveLength(1);

    onEvent({ type: 'user.transcript', text: 'Open Calendar, stop.', done: false, candidateId: 'utt-trail-done' });
    onEvent({ type: 'speech.stopped', candidateId: 'utt-trail-done', durationMs: 500 });
    onEvent({ type: 'user.transcript', text: 'Open Calendar, stop.', done: true, candidateId: 'utt-trail-done' });
    onEvent({ type: 'response.created', responseId: 'resp-trail-done' });
    await flushMicrotasks();

    const stopAcks = harness.upstreamInjectItem.mock.calls.filter(
      ([text]) => String(text).includes("Calendar is already open. I'll stop here."),
    );
    expect(stopAcks).toHaveLength(1);
    expect(harness.toolCalls).toHaveLength(1);
    expect(harness.upstreamRespond).not.toHaveBeenCalled();

    const blockedAfterStop = await onToolCall({
      callId: 'call-trail-done',
      responseId: 'resp-trail-done',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Calendar follow-on',
        short_name: '日历后续',
        lane_key: 'cal-stop',
        submission_key: 'sub-cal-stop',
        prompt: 'Open Calendar and schedule a meeting',
      }),
      origin: 'function_call',
    });
    expect(blockedAfterStop).toBe("Calendar is already open. I'll stop here.");
    expect(harness.startBackgroundTask).not.toHaveBeenCalled();

    // Non-retraction phrases containing "stop"/"cancel" must NOT false-trigger retraction.
    expect(detectEarlyFirstStepRetraction('Open Calendar to cancel my meeting')).toBeNull();
    expect(detectEarlyFirstStepRetraction('Open Calendar, stop the timer.')).toBeNull();
    expect(detectEarlyFirstStepRetraction('Open Bus Stop')).toBeNull();
    expect(detectEarlyFirstStepRetraction('Open Calendar, stop, open Notes')).toBe('replace');
  });

  it('uses originating utterance speech-stop timestamp for ordinary delegate arriving after another turn stops', async () => {
    const { onEvent, onToolCall } = await startCall();

    // Utterance A finishes at aStop.
    onEvent({ type: 'speech.started', candidateId: 'utt-ord-A' });
    vi.advanceTimersByTime(250);
    const aStop = Date.now();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-ord-A', durationMs: 250 });
    onEvent({ type: 'user.transcript', text: 'Summarize my Q4 budget', done: true, candidateId: 'utt-ord-A', itemId: 'turn-ord-A' });
    onEvent({ type: 'response.created', responseId: 'resp-ord-A' });
    await flushMicrotasks();

    // Utterance B starts and finishes at a later distinct timestamp bStop.
    vi.advanceTimersByTime(600);
    onEvent({ type: 'speech.started', candidateId: 'utt-ord-B' });
    vi.advanceTimersByTime(200);
    const bStop = Date.now();
    expect(bStop - aStop).toBe(800);
    onEvent({ type: 'speech.stopped', candidateId: 'utt-ord-B', durationMs: 200 });
    onEvent({ type: 'user.transcript', text: 'What is two plus two?', done: true, candidateId: 'utt-ord-B', itemId: 'turn-ord-B' });
    onEvent({ type: 'response.created', responseId: 'resp-ord-B' });
    await flushMicrotasks();

    // Now A's ordinary delegate arrives via onToolCall bound to resp-ord-A (utterance A) AFTER B stopped!
    vi.advanceTimersByTime(50);
    const dispatchTimeA = Date.now();
    await onToolCall({
      callId: 'call-ord-A',
      responseId: 'resp-ord-A',
      name: 'delegate_task',
      arguments: JSON.stringify({
        title: 'Summarize Q4',
        short_name: '总结预算',
        lane_key: 'budget-a',
        submission_key: 'sub-budget-a',
        prompt: 'Summarize my Q4 budget',
      }),
      origin: 'function_call',
    });
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(1);
    const [[workIdA]] = harness.startBackgroundTask.mock.calls;

    vi.advanceTimersByTime(30);
    emitAgent(SESSION_ID, { type: 'tool_call_start', data: { id: 'ord-obs-1', name: 'mcp__cua-driver__screenshot', arguments: {} } }, workIdA);
    vi.advanceTimersByTime(40);
    emitAgent(SESSION_ID, { type: 'tool_call_end', data: { toolCallId: 'ord-obs-1', success: true, output: 'ok' } }, workIdA);
    vi.advanceTimersByTime(25);
    const actionStartA = Date.now();
    emitAgent(SESSION_ID, { type: 'tool_call_start', data: { id: 'ord-act-1', name: 'mcp__cua-driver__click', arguments: {} } }, workIdA);
    vi.advanceTimersByTime(15);
    emitAgent(SESSION_ID, { type: 'tool_call_end', data: { toolCallId: 'ord-act-1', success: true, output: 'ok' } }, workIdA);

    const spansA = firstActionSpans().filter((s) => s.attributes['voice_work.work_item_id'] === workIdA);
    expect(spansA).toHaveLength(1);
    expect(spansA[0].attributes).toMatchObject({
      'voice_work.speech_stopped_at': aStop,
      'voice_work.speech_to_dispatch_ms': dispatchTimeA - aStop,
      'voice_work.speech_to_first_action_ms': actionStartA - aStop,
      'voice_work.observe_ms': 40,
      'voice_work.think_ms': (actionStartA - aStop) - 40,
      'voice_work.act_ms': 15,
      'voice_work.first_action': 'click',
    });
    expect(spansA[0].attributes['voice_work.speech_stopped_at']).not.toBe(bStop);

    // An ordinary delegate bound to utterance C (which has NOT stopped yet) must NOT borrow bStop.
    onEvent({ type: 'speech.started', candidateId: 'utt-ord-C' });
    vi.advanceTimersByTime(40);
    await dispatchVoiceIntent({
      kind: 'delegate_task',
      title: 'Check report',
      prompt: 'Check the latest report',
      laneKey: 'report-c',
      utteranceId: 'utt-ord-C',
    });
    expect(harness.startBackgroundTask).toHaveBeenCalledTimes(2);
    const workIdC = harness.startBackgroundTask.mock.calls[1][0];
    vi.advanceTimersByTime(20);
    const actionStartC = Date.now();
    emitAgent(SESSION_ID, { type: 'tool_call_start', data: { id: 'ord-act-c', name: 'mcp__cua-driver__click', arguments: {} } }, workIdC);
    vi.advanceTimersByTime(10);
    emitAgent(SESSION_ID, { type: 'tool_call_end', data: { toolCallId: 'ord-act-c', success: true, output: 'ok' } }, workIdC);
    expect(firstActionSpans().filter((s) => s.attributes['voice_work.work_item_id'] === workIdC)).toHaveLength(0);

    vi.advanceTimersByTime(120);
    const cStop = Date.now();
    onEvent({ type: 'speech.stopped', candidateId: 'utt-ord-C', durationMs: 190 });
    const spansC = firstActionSpans().filter((s) => s.attributes['voice_work.work_item_id'] === workIdC);
    expect(spansC).toHaveLength(1);
    expect(spansC[0].attributes['voice_work.speech_stopped_at']).toBe(cStop);
    expect(spansC[0].attributes['voice_work.speech_to_first_action_ms']).toBe(actionStartC - cStop);
    expect(Number(spansC[0].attributes['voice_work.speech_to_first_action_ms'])).toBeLessThan(0);

    if (process.env.VOICE_EARLY_TRACE === '1') {
      process.stdout.write(`TRACE_ORDINARY_ORIGIN=${JSON.stringify({ workIdA, aStop, bStop, telemetryA: spansA[0].attributes, workIdC, cStop, telemetryC: spansC[0].attributes })}\n`);
    }
  });

  it('opens on a correctly picked target whose confidence sits in the usual jev-1.16 range (0.62), but not below 0.5', async () => {
    // 1.16 回放实录：「打开计算器，帮我算一下这个月的房租」目标 0.64、意图 0.98、就绪 0.97。
    const judge = (kind: number, target: number) => judgeVoiceEarlyFirstStepWithJev(
      { text: 'Open Calculator', stage: 'partial' },
      async () => ({
        early_first_step_kind: { choice: 'open_app', confidence: kind },
        early_first_step_target: { choice: 'app_1', confidence: target },
        early_first_step_confident: { noul: 0.95 },
      }) as JevAnswers,
    );
    expect((await judge(0.98, 0.62))?.action).toEqual({ kind: 'open_application', targetApp: 'Calculator' });
    expect(await judge(0.98, 0.45)).toBeNull();
    expect(await judge(0.62, 0.98)).toBeNull();
  });
});
