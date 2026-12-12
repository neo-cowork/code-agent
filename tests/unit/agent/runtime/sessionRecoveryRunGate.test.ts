import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { runStartupContextAssembly } from '../../../../src/host/agent/runtime/conversationRuntimeContextBootstrap';

const recovery = vi.hoisted(() => ({
  checkPreviousSession: vi.fn(async (_sessionId: string, _workingDirectory: string): Promise<string | null> =>
    '上次会话（下期选题讨论）可能未完成'),
}));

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
vi.mock('../../../../src/host/agent/sessionRecovery', () => ({ getSessionRecoveryService: () => recovery }));

const PROMPT = '每天 9 点把我们刚才聊的选题再查一遍新进展';

function runContext(sessionId: string, includeSessionRecovery?: boolean): RuntimeContext {
  return {
    sessionId,
    messages: [{ id: `${sessionId}-user`, role: 'user', content: PROMPT, timestamp: 1 }],
    workingDirectory: '/tmp/newsletter-notes', onEvent: vi.fn(),
    memoryMode: 'auto', persistLongTermMemory: true,
    ...(includeSessionRecovery === undefined ? {} : { includeSessionRecovery }),
    modelConfig: { provider: 'test-provider', model: 'test-model' },
    systemPrompt: '', control: ControlState.forTest(),
    stats: RunStatsState.forTest(), turn: TurnState.forTest(),
    turnQualityState: {},
  } as unknown as RuntimeContext;
}

async function startNonSimpleRun(ctx: RuntimeContext): Promise<{ status: string; injected: string[] }> {
  const injected: string[] = [];
  const status = await runStartupContextAssembly(ctx, { injectSystemMessage: (content: string) => { injected.push(content); } }, {
    userMessage: PROMPT, isSimpleTask: false,
    injectActivityContext: vi.fn().mockResolvedValue(undefined),
    bootstrapDesktopDerivedContext: vi.fn().mockResolvedValue(undefined),
  });
  return { status, injected };
}

beforeEach(() => { recovery.checkPreviousSession.mockClear(); });

describe('cross-session recovery is a per-run switch', () => {
  it('a run with includeSessionRecovery=false never reads the previous session and injects no recovery block', async () => {
    const { status, injected } = await startNonSimpleRun(runContext('cron-run-session', false));
    expect(status).toBe('proceed');
    expect(recovery.checkPreviousSession).not.toHaveBeenCalled();
    expect(injected.some((content) => content.includes('<session-recovery>'))).toBe(false);
  });

  it('a run that does not set the switch still reads the previous same-folder session and injects its recovery block', async () => {
    const { status, injected } = await startNonSimpleRun(runContext('chat-session'));
    expect(status).toBe('proceed');
    expect(recovery.checkPreviousSession).toHaveBeenCalledTimes(1);
    expect(recovery.checkPreviousSession).toHaveBeenCalledWith('chat-session', '/tmp/newsletter-notes');
    expect(injected.some((content) => content.includes('<session-recovery>') && content.includes('上次会话'))).toBe(true);
  });
});
