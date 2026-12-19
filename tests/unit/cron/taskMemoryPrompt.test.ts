import { writeFileSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentAction } from '../../../src/shared/contract/cron';
import type { DatabaseService } from '../../../src/host/services/core/databaseService';
import type { SessionManager } from '../../../src/host/services/infra/sessionManager';

const state = vi.hoisted(() => {
  const webMode = process.env.CODE_AGENT_WEB_MODE;
  process.env.CODE_AGENT_WEB_MODE = 'true';
  return {
    webMode,
    db: undefined as DatabaseService | undefined,
    sessions: undefined as SessionManager | undefined,
  };
});
afterAll(() => {
  if (state.webMode === undefined) delete process.env.CODE_AGENT_WEB_MODE;
  else process.env.CODE_AGENT_WEB_MODE = state.webMode;
});
vi.mock('../../../src/host/services/core/databaseService', async (importOriginal) => ({
  ...await importOriginal<object>(), getDatabase: () => state.db,
}));
vi.mock('../../../src/host/services/infra/sessionManager', async (importOriginal) => ({
  ...await importOriginal<object>(), getSessionManager: () => state.sessions,
}));
// Keep background language-server installs and OS notifications out of the isolated run.
vi.mock('../../../src/host/agent/orchestrator/workspaceServices', () => ({
  initializeLSP: async () => undefined,
  updateSkillWatcher: async () => undefined,
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({
  notificationService: { notifyTaskComplete: vi.fn(), notifyNeedsInput: vi.fn(), retractNeedsInput: vi.fn() },
}));
vi.unmock('better-sqlite3');
import { DatabaseService as Database } from '../../../src/host/services/core/databaseService';
import { SessionManager as Sessions } from '../../../src/host/services/infra/sessionManager';
import { resolveSessionDefaultModelConfig } from '../../../src/host/services/core/sessionDefaults';
import { ModelRouter } from '../../../src/host/model/modelRouter';
import { executeCronAgentAction } from '../../../src/host/cron/cronAgentAction';
import { getTaskManager, initTaskManager, resetTaskManager } from '../../../src/host/task/TaskManager';
import { loadSoul } from '../../../src/host/prompts/soulLoader';
import { setPromptOverride, resetPromptOverride } from '../../../src/host/prompts/registry';

let folder: string;
beforeAll(async () => {
  folder = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'memory-request-')));
  vi.stubEnv('CODE_AGENT_DATA_DIR', folder);
  vi.stubEnv('CODE_AGENT_MODEL_ENGINE', 'legacy');
  vi.stubEnv('EVAL_DISABLED', 'true');
  state.db = new Database(folder);
  await state.db.initialize();
  state.sessions = new Sessions();
  resetTaskManager();
  initTaskManager();
  getTaskManager().initialize({
    configService: {
      getSettings: () => ({
        permissions: { autoApprove: { read: false, write: false, execute: false, network: false } },
        models: { default: 'xiaomi', providers: { xiaomi: { enabled: true, model: 'mimo-v2.6-flash' } } },
      }),
      getApiKey: () => 'fixture',
      getServiceApiKey: () => '',
      isDevModeAutoApproveEnabled: () => false,
    } as never,
    onAgentEvent: () => undefined,
  });
});

afterEach(() => {
  resetPromptOverride('identity.memorySystem');
  vi.restoreAllMocks();
});

afterAll(async () => {
  resetTaskManager();
  await state.sessions?.dispose();
  state.db?.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

describe('provider system messages for persisted task memory', () => {
  it.each(['default', 'custom'])('interleaves off and auto in chat and cron with %s soul', async soul => {
    const custom = soul === 'custom';
    const soulFile = path.join(folder, 'SOUL.md');
    if (custom) writeFileSync(soulFile, 'Custom pilot assistant');
    else rmSync(soulFile, { force: true });
    loadSoul();
    const model = vi.spyOn(ModelRouter.prototype, 'inference').mockResolvedValue({
      type: 'text', content: 'Launch review complete.', finishReason: 'end_turn',
      usage: { inputTokens: 100, outputTokens: 5 },
    } as never);
    const override = 'Remember pilot preferences using MemoryWrite.';
    const checkRequest = (off: boolean, overridden: boolean) => {
      const messages = model.mock.calls.at(-1)?.[0] ?? [];
      const system = messages.filter(m => m.role === 'system').map(m => m.content).join('\n');
      expect(system.includes('<memory_system>'), 'provider memory block').toBe(!off && !overridden);
      expect(system.includes('For explicit remember requests, call Write or MemoryWrite')).toBe(!off && !overridden);
      expect(system.includes(override)).toBe(!off && overridden);
      expect(system).toContain('Never commit secrets');
      expect(system.includes('Custom pilot assistant')).toBe(custom);
      if (off) expect(JSON.stringify(messages)).toContain('memory-off-notice');
      model.mockClear();
    };
    for (const memoryMode of ['off', 'auto', 'off'] as const) {
      const source = await state.sessions!.createSession({
        title: 'Pilot', memoryMode, workingDirectory: folder, modelConfig: resolveSessionDefaultModelConfig(),
      });
      const action: AgentAction = {
        type: 'agent', agentType: 'default', prompt: 'Report launch prerequisites.', context: { sourceSessionId: source.id },
      };
      const definition = {
        id: source.id, name: 'Pilot', scheduleType: 'cron', schedule: { type: 'cron', expression: '0 9 * * 1' },
        action, enabled: true, createdAt: 1, updatedAt: 1, runsOn: 'local',
      } as const;
      const tm = getTaskManager();
      const chat = tm.getOrCreateCurrentOrchestrator(source.id)!;
      await chat.sendMessage(action.prompt);
      await tm.whenAgentEventsSettled(source.id);
      checkRequest(memoryMode === 'off', false);
      setPromptOverride('identity.memorySystem', override);
      let childId = '';
      await executeCronAgentAction({
        loadJob: () => definition, updateJob: async () => undefined, deliverCronResult: async () => undefined,
        recordSessionId: async (_, id) => { childId = id; },
      }, definition, action, source.id);
      await tm.whenAgentEventsSettled(childId);
      expect(state.db!.getSession(childId)?.memoryMode).toBe(memoryMode);
      checkRequest(memoryMode === 'off', true);
      resetPromptOverride('identity.memorySystem');
    }
  }, 90000);
});
