import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { runStartupContextAssembly } from '../../../../src/host/agent/runtime/conversationRuntimeContextBootstrap';
import { recordSessionStart } from '../../../../src/host/lightMemory/sessionMetadata';

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() }),
  logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));
vi.mock('../../../../src/host/services', () => ({
  getSessionManager: () => ({ getTodos: vi.fn().mockResolvedValue([]) }),
}));
vi.mock('../../../../src/host/utils/seedMemoryInjector', () => ({
  buildPackedManualPreferences: vi.fn().mockResolvedValue(null),
  buildPackedSeedMemory: vi.fn().mockResolvedValue(null),
  buildPackedUserDirectives: vi.fn().mockResolvedValue(null),
  buildSeedMemoryBlock: vi.fn().mockReturnValue(null),
}));
vi.mock('../../../../src/host/lightMemory/sessionMetadata', () => ({ recordSessionStart: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../../../src/host/lightMemory/recentConversations', () => ({ buildRecentConversationsBlock: vi.fn().mockResolvedValue(null) }));
vi.mock('../../../../src/host/agent/sessionRecovery', () => ({ getSessionRecoveryService: () => ({ checkPreviousSession: vi.fn().mockResolvedValue(null) }) }));

function firstTurnContext(sessionId: string, memoryMode: 'auto' | 'off', persistLongTermMemory: boolean): RuntimeContext {
  return {
    sessionId,
    messages: [{ id: `${sessionId}-user`, role: 'user', content: 'Summarize notes.txt into 3 bullet points', timestamp: 1 }],
    workingDirectory: '/tmp/meeting-notes', onEvent: vi.fn(),
    memoryMode, persistLongTermMemory,
    modelConfig: { provider: 'test-provider', model: 'test-model' },
    systemPrompt: '', control: ControlState.forTest(),
    stats: RunStatsState.forTest(), turn: TurnState.forTest(),
    turnQualityState: {},
  } as unknown as RuntimeContext;
}

function startRun(ctx: RuntimeContext) {
  return runStartupContextAssembly(ctx, { injectSystemMessage: vi.fn() }, {
    userMessage: 'Summarize notes.txt into 3 bullet points', isSimpleTask: true,
    injectActivityContext: vi.fn().mockResolvedValue(undefined),
    bootstrapDesktopDerivedContext: vi.fn().mockResolvedValue(undefined),
  });
}

beforeEach(() => { vi.clearAllMocks(); });

describe('session start usage stats respect the long-term memory gate', () => {
  it('memoryMode=off (persistLongTermMemory forced false) does not record the session start', async () => {
    expect(await startRun(firstTurnContext('memory-off-session', 'off', false))).toBe('proceed');
    expect(recordSessionStart).not.toHaveBeenCalled();
  });

  it('an eval run with persistLongTermMemory=false does not record the session start', async () => {
    expect(await startRun(firstTurnContext('eval-session', 'auto', false))).toBe('proceed');
    expect(recordSessionStart).not.toHaveBeenCalled();
  });

  it('a normal first turn still records the session start', async () => {
    expect(await startRun(firstTurnContext('normal-session', 'auto', true))).toBe('proceed');
    expect(recordSessionStart).toHaveBeenCalledTimes(1);
    expect(recordSessionStart).toHaveBeenCalledWith('normal-session');
  });
});
