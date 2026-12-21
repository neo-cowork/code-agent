import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, Message, Session } from '../../../../src/shared/contract';
import type { ConfigService } from '../../../../src/host/services/core/configService';

vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import { AgentOrchestrator } from '../../../../src/host/agent/agentOrchestrator';
import { getApplicationRunRegistry, resetApplicationRunRegistryForTests } from '../../../../src/host/app/applicationRunRegistry';
import { DurableRunKernel } from '../../../../src/host/runtime/durableRunKernel';
import { DurableRunRepository } from '../../../../src/host/services/core/repositories/DurableRunRepository';
import { SessionRepository } from '../../../../src/host/services/core/repositories/SessionRepository';
import { applySchema } from '../../../../src/host/services/core/database/schema';
import { applySessionsMigrations } from '../../../../src/host/services/core/database/migrations';
import { applyConversationBranchSchema } from '../../../../src/host/services/core/database/schemaConversationBranch';
import { DEFAULT_SETTINGS } from '../../../../src/host/services/core/configDefaults';
import { settlePrimaryRunSessionStatus } from '../../../../src/host/task/backgroundTaskTerminal';
import { ModelRouter } from '../../../../src/host/model/modelRouter';
import { stampAssistantMessageCorrelation } from '../../../../src/host/session/assistantCorrelation';
import { executeDistillRun } from '../../../../src/host/services/skills/distillExecutor';
import { registerSkillExecutor, runRegisteredSkillExecutor, unregisterSkillExecutor } from '../../../../src/host/services/skills/skillExecutorRegistry';
import * as workspaceServices from '../../../../src/host/agent/orchestrator/workspaceServices';
import * as locale from '../../../../src/host/config/hostUiLocale';

const store = vi.hoisted(() => ({
  sessions: undefined as SessionRepository | undefined,
}));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => 'distill-session',
    getSession: async (id: string) => store.sessions?.getSession(id),
    addMessageToSession: async (id: string, message: Message) => {
      stampAssistantMessageCorrelation(message);
      return store.sessions?.addMessage(id, message);
    },
    updateSession: async (id: string, updates: Partial<Session>) => store.sessions?.updateSession(id, updates),
    getSessionMetadata: () => undefined,
    getTodos: async () => [],
    saveTodos: async () => {},
  }),
}));
vi.mock('../../../../src/host/agent/agentRequirementsAnalyzer', () => ({
  getAgentRequirementsAnalyzer: () => ({ analyze: async () => ({ needsAutoAgent: false }) }),
}));
vi.mock('../../../../src/host/agent/orchestrator/agentRoutingResolver', () => ({ resolveAgentRouting: async () => null }));
vi.mock('../../../../src/host/services/wake/userReturn', () => ({ cancelTimeWakesOnUserReturn: async () => {} }));

describe('manual distill presentation through normal chat', () => {
  let root: string;
  let db: Database.Database;
  let runs: DurableRunRepository;
  let orchestrator: AgentOrchestrator;
  let events: AgentEvent[];
  let writes: Promise<void>[];

  beforeEach(() => {
    // Reopening the session can start external language servers that outlive this chat fixture.
    vi.spyOn(workspaceServices, 'initializeLSP').mockResolvedValue(undefined);
    vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
    vi.stubEnv('EVAL_DISABLED', 'true');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    root = realpathSync(mkdtempSync(path.join(tmpdir(), 'distill-chat-')));
    db = new Database(path.join(root, 'test.db'));
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    applySchema(db, logger as never);
    applySessionsMigrations(db, logger as never);
    applyConversationBranchSchema(db, { backfillLegacy: false });
    store.sessions = new SessionRepository(db);
    store.sessions.createSession({ id: 'distill-session', title: 'Meeting summary', modelConfig: { provider: 'xiaomi', model: 'mimo-v2.6-flash' }, workingDirectory: root, createdAt: 1, updatedAt: 1, status: 'running' } as Session);
    runs = new DurableRunRepository(db);
    runs.migrate();
    const registry = getApplicationRunRegistry();
    registry.configureDurableKernel(new DurableRunKernel({ stores: runs, ownerId: 'test-host', processInstanceId: 'test-process', leaseDurationMs: 60000 }));
    events = []; writes = [];
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.models = { ...settings.models, default: 'xiaomi', providers: { xiaomi: { enabled: true, apiKey: 'fixture-key', model: 'mimo-v2.6-flash' } } };
    const config = { getSettings: () => settings, getApiKey: () => 'fixture-key', getServiceApiKey: () => '', isDevModeAutoApproveEnabled: () => false } as unknown as ConfigService;
    orchestrator = new AgentOrchestrator({ configService: config, runRegistry: registry, hasApprovalUi: () => false, getHomeDir: () => root, onEvent: (event) => {
      events.push(event);
      if (event.type === 'agent_cancelled' || event.type === 'agent_complete') writes.push(settlePrimaryRunSessionStatus('distill-session', event.type, new Map()));
    } });
    orchestrator.setSessionId('distill-session');
    orchestrator.setWorkingDirectory(root, { syncWorkspaceServices: false });
    vi.spyOn(locale, 'getHostUiLocale').mockReturnValue('zh');
  });

  afterEach(async () => {
    unregisterSkillExecutor('distill');
    await Promise.all(writes);
    await orchestrator.drainWorkspaceServices();
    await orchestrator.drainPostTerminalWork();
    resetApplicationRunRegistryForTests();
    vi.restoreAllMocks(); vi.unstubAllEnvs();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    db.close(); rmSync(root, { recursive: true, force: true });
    store.sessions = undefined;
  });

  const empty = '「整理常用流程」没有发现重复出现的做法，所以没有生成技能草稿。';
  const leak = '阶段 3 频率验证（硬门）。重复信号，盘点到的现有资产 commands: 1 / skills: 1 / agents: 1。Stage 3 frequency verification, hard gate, repeated signals.';
  const workflow = 'weekly deploy checklist report workflow';

  it.each([
    ['history', empty],
    ['invented tool', empty],
    ['no history', empty],
    ['covered', '已有的「weekly-report」可以处理这项工作，所以没有生成技能草稿。'],
    ['verified', 'Preview ready.'],
    ['failed', 'Inventory unavailable.'],
    ['timeout', 'Execution timed out.'],
    ['busy', 'Already running.'],
    ['auto', 'Scheduled run complete.'],
  ])('leak injection with %s', async (scenario, expected) => {
    const now = Date.now();
    const hits = ['a', 'b', 'c', 'd'].map(messageId => ({
      messageId, sessionId: 'history', timestamp: now, snippet: workflow, kind: 'user_text' as const, toolName: null,
    }));
    const proposalGenerator = vi.fn(async () => []);
    registerSkillExecutor('distill', request => executeDistillRun(request, {
      db: {
        listSessions: () => scenario === 'no history' ? [] : [
          { id: 'history', title: workflow, workingDirectory: root, createdAt: now, updatedAt: now },
        ],
        getRecentMessages: () => [],
        searchTranscriptFts: () => scenario === 'verified' ? hits : [],
        getTranscriptAround: (id: string) => ({
          sessionId: 'history', messages: [{ matched: true, message: { id, role: 'user', content: workflow, timestamp: now } }],
        }),
      },
      inventory: async () => {
        if (scenario === 'failed') throw new Error('Inventory unavailable.');
        if (scenario === 'timeout' || scenario === 'busy') await new Promise(() => {});
        return {
          commands: [{ name: 'notes' }], agents: ['writer'], rejectedNames: [],
          skills: [{ name: 'weekly-report', description: scenario === 'covered' ? workflow : '' }],
        };
      },
      signalExtractor: () => [{
        id: 'weekly', title: workflow, content: workflow, queries: [workflow], sessionId: 'history', sourceKind: 'message',
      }],
      proposalGenerator,
    }), { timeoutMs: 50 });
    if (scenario === 'busy') {
      await runRegisteredSkillExecutor({ skillName: 'distill', matchKind: 'slash', workingDirectory: root });
    }
    const protectedReply = ['no history', 'history', 'covered', 'invented tool'].includes(scenario);
    const content = protectedReply ? leak : expected;
    let requestText = '';
    const model = vi.spyOn(ModelRouter.prototype, 'inference').mockImplementation(async (messages, _tools, _config, stream) => {
      requestText = JSON.stringify(messages);
      if (protectedReply) await stream?.({ type: 'reasoning', content: leak });
      await stream?.({ type: 'text', content });
      if (scenario === 'invented tool') {
        await stream?.({ type: 'tool_call_start', toolCall: { index: 0, name: 'delegate_task' } });
        return {
          type: 'tool_use', content, thinking: leak,
          toolCalls: [{ id: 'invented', name: 'delegate_task', arguments: {} }],
          contentParts: [{ type: 'tool_call', toolCallId: 'invented' }],
        };
      }
      return {
        type: 'text', content, contentParts: [{ type: 'text', text: content }],
        responsesOutput: [{ type: 'message', content }],
      };
    });
    await orchestrator.sendMessage(scenario === 'auto' ? '/distill --auto' : '/distill', undefined, { mode: 'normal', disableAutoAgent: true });
    await Promise.all(writes);
    expect(model).toHaveBeenCalledTimes(1);
    const status = ['busy', 'timeout', 'failed'].includes(scenario) ? scenario : 'completed';
    expect(requestText).toContain(`<skill-execution-report status=\\"${status}\\"`);
    if (status === 'completed') {
      expect(requestText).toContain('commands: 1 / skills: 1 / agents: 1');
      expect(requestText).toContain('## 阶段 3 频率验证（硬门');
      if (scenario !== 'no history') expect(requestText).toContain('## 阶段 6');
    }
    if (scenario === 'failed') expect(requestText).toContain('Inventory unavailable.');
    if (scenario === 'covered') expect(requestText).toContain('skill:weekly-report');
    expect(proposalGenerator).toHaveBeenCalledTimes(scenario === 'verified' ? 1 : 0);
    const deltas = events.flatMap(event => event.type === 'message_delta' ? [event.data.text] : []);
    expect(deltas.join('')).toBe(expected);
    const reloaded = new SessionRepository(db).getMessages('distill-session').filter(m => m.role === 'assistant');
    expect(reloaded.map(m => m.content)).toEqual([expected]);
    expect(JSON.stringify(reloaded)).not.toContain('硬门');
    expect(JSON.stringify(reloaded)).not.toContain('invented');
    expect(events.flatMap(event => event.type === 'message' && event.data.role === 'assistant' ? [event.data.content] : [])).toEqual([expected]);
    expect(events.some(event => event.type === 'stream_tool_call_start')).toBe(false);
  });
});
