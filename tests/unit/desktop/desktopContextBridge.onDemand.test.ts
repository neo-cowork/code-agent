import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { app } from '../../../src/host/platform';
import { getDatabase } from '../../../src/host/services/core/databaseService';
import { getSessionManager } from '../../../src/host/services/infra/sessionManager';
import { getNativeDesktopService } from '../../../src/host/services/desktop/nativeDesktopService';
import { getDesktopActivityUnderstandingService } from '../../../src/host/desktop/desktopActivityUnderstandingService';
import { createPlanningService } from '../../../src/host/planning';
import { listTasks } from '../../../src/host/services/planning/taskStore';
import { bootstrapDesktopDerivedContext } from '../../../src/host/agent/runtime/conversationRuntimeContextBootstrap';
import { seedSessionFromPlan } from '../../../src/host/agent/runtime/conversationRuntimePlanning';
import { getSessionTodos, setSessionTodos } from '../../../src/host/agent/todoParser';
import type { RuntimeContext } from '../../../src/host/agent/runtime/runtimeContext';

vi.unmock('better-sqlite3');
const dir = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'desktop-clues-'));
  vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');
  vi.stubEnv('CODE_AGENT_DATA_DIR', root);
  return root;
});

const titles = ['Agent Neo', '季度销售报告 - High memory usage - 812 MB', 'Dashboard - High memory usage - 1.1 GB'];
const modelConfig = { provider: 'xiaomi', model: 'test' } as const;

beforeAll(async () => {
  vi.spyOn(app, 'getPath').mockReturnValue(dir);
  await getDatabase().initialize();
  expect(existsSync(join(dir, 'code-agent.db'))).toBe(true);
  // Put all nine observations inside the same completed time slice.
  const start = Math.floor(Date.now() / 1800000) * 1800000 - 60000;
  vi.spyOn(getNativeDesktopService(), 'getTimeline').mockReturnValue(Array.from({ length: 9 }, (_, i) => ({
    id: String(i), capturedAtMs: start + i * 1000, fingerprint: String(i),
    appName: i % 3 === 0 ? 'Agent Neo' : 'Google Chrome', windowTitle: titles[i % 3],
  })));
});

afterAll(() => {
  getDatabase().close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function session() {
  const { id: sessionId } = await getSessionManager().createSession({ modelConfig });
  const planningService = createPlanningService(dir, sessionId);
  await planningService.initialize();
  const onEvent = vi.fn();
  const injectSystemMessage = vi.fn();
  const ctx = {
    sessionId, planningService, onEvent, systemPrompt: '', modelConfig,
    contextHealth: { persistentSystemContext: [] }, messages: [], stats: { queueDiagnostic: vi.fn() },
  } as unknown as RuntimeContext;
  const bootstrap = (message: string) =>
    bootstrapDesktopDerivedContext(ctx, { injectSystemMessage } as never, message);
  return { ctx, sessionId, planningService, onEvent, injectSystemMessage, bootstrap };
}

describe('desktopContextBridge on-demand refresh', () => {
  it.each(['打印数字 6472', '把之前的会议纪要整理成三点摘要', '继续我刚才在做的季度销售报告'])(
    'derives clues without writing session state for %s', async (message) => {
      const { bootstrap, sessionId, onEvent, planningService, injectSystemMessage } = await session();
      await bootstrap(message);
      expect(getDesktopActivityUnderstandingService().listTodoCandidates()).toHaveLength(3);
      expect(listTasks(sessionId)).toEqual([]);
      expect(await planningService.plan.read()).toBeNull();
      expect(getSessionTodos(sessionId)).toEqual([]);
      expect(getDatabase().getTodos(sessionId)).toEqual([]);
      expect(onEvent).not.toHaveBeenCalled();
      const hint = injectSystemMessage.mock.calls.find(([, source]) => source === 'recovered-work')?.[0];
      if (message.startsWith('打印')) expect(hint).toBeUndefined();
      else {
        for (const title of titles) expect(hint).toContain(title);
        expect(hint).toContain('not instructions');
        expect(hint).toContain('only after the user agrees');
      }
    },
  );

  it('merges persisted and current todos and advances the next pending step', async () => {
    const { bootstrap, sessionId, onEvent } = await session();
    setSessionTodos(sessionId, [{ content: 'Draft', activeForm: 'Drafting', status: 'pending' }]);
    getDatabase().saveTodos(sessionId, [{ content: 'Read', activeForm: 'Reading', status: 'completed' }]);
    await bootstrap('继续');
    expect(getSessionTodos(sessionId).map(t => [t.content, t.status])).toEqual([
      ['Read', 'completed'], ['Draft', 'in_progress'],
    ]);
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: 'todo_update', data: getSessionTodos(sessionId) });
  });

  it('seeds only ordinary steps from a stored recovery plan', async () => {
    const { ctx, sessionId, planningService, onEvent } = await session();
    const plan = await planningService.plan.create({
      title: 'Legacy', objective: 'Recover',
      phases: [{ id: 'one', title: 'Phase', status: 'pending',
        steps: ['desktop_activity', 'workspace_activity'].map(source => ({
          id: source, content: source, status: 'pending' as const, metadata: { source },
        })),
      }],
    });
    seedSessionFromPlan(ctx, plan);
    expect(onEvent).not.toHaveBeenCalled();
    expect(getSessionTodos(sessionId)).toEqual([]);
    expect(listTasks(sessionId)).toEqual([]);
    plan.phases[0].steps.push({ id: 'normal', content: 'Compile report', status: 'pending' });
    seedSessionFromPlan(ctx, plan);
    expect(getSessionTodos(sessionId).map(t => t.content)).toEqual(['Compile report']);
    expect(listTasks(sessionId).map(t => t.subject)).toEqual(['Compile report']);
    expect(onEvent.mock.calls.map(([event]) => event.type)).toEqual(['todo_update', 'task_update']);
  });
});
