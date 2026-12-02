// N-FIX-BROWSER-WAIT-FOR-USER-RESUME-W2-FU1-FU1: after wait_for_user times out the window stays open on the page the
// user signed in to. When the model continues with its own delegate_task, its plan says "reopen / refresh the page";
// the background task must also learn the window is kept, or it navigates the kept page again.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import type { ToolContext } from '../../../../src/host/protocol/tools';
import type { BrowserService } from '../../../../src/host/services/infra/browserService';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { getSessionCommandCenter, resetSessionCommandCenterForTest } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { buildDelegatedTaskPrompt } from '../../../../src/host/services/commandCenter/delegationGuidance';
import { KeptBrowserRegistry } from '../../../../src/host/services/surfaceExecution/keptBrowserRegistry';

const holder = vi.hoisted(() => ({ registry: null as unknown }));
vi.mock('../../../../src/host/services/surfaceExecution/keptBrowserRegistry', async (original) => ({
  ...(await original<typeof import('../../../../src/host/services/surfaceExecution/keptBrowserRegistry')>()),
  getKeptBrowserRegistry: () => holder.registry,
}));
const messages = vi.hoisted(() => ({ getMessages: vi.fn(async () => [{ id: 'continue', role: 'user', content: '好了，继续' }]) }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => messages }));

const SESSION = 'kept-note-session';
const URL = 'http://127.0.0.1:61754/late';
const scope = createWorkspaceScope('kept-note', [{ sourceId: 'project-source', path: '/tmp/kept-note', role: 'primary', access: 'read_write' }]);
const ctx = {
  sessionId: SESSION, sourceMessageId: 'continue', workspace: scope.primaryRoot, workspaceScope: scope,
  workingDir: '/tmp/kept-note', abortSignal: new AbortController().signal,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, emit: vi.fn(),
} satisfies ToolContext;
// What the model wrote in the a3 real run (rework-r1): it asks to reopen the page.
const modelPlan = '用户刚刚已经自己在浏览器里登录了。请重新打开（或复用同一浏览器会话）该页面，读取分馆、时间和值班人。';
const args = { title: '读取值班表', short_name: '读值班', lane_key: 'duty', submission_key: 'duty-1', prompt: modelPlan };

function registryWithParkedWindow(parked: boolean): KeptBrowserRegistry {
  const registry = new KeptBrowserRegistry({ setKept: vi.fn(), releaseAgent: vi.fn(async () => undefined), isServiceAlive: () => true });
  if (parked) {
    registry.register({
      conversationId: SESSION, serviceKey: 'surface-key', url: URL, title: '东桥图书馆 · 西馆本周值班',
      browserService: { onSessionChanged: () => () => undefined, listTabs: () => [] } as unknown as BrowserService,
      parkedForUser: true,
    });
  }
  return registry;
}

describe('delegate_task tells a background task about the window kept for the user', () => {
  afterEach(() => { resetSessionCommandCenterForTest(); vi.restoreAllMocks(); });

  it('a model-written plan gets the kept-window note; the chat still shows only the plan', async () => {
    holder.registry = registryWithParkedWindow(true);
    const spawn = vi.spyOn(getSessionCommandCenter(), 'spawn');

    const result = await executeDelegateTask(args, ctx, async () => ({ allow: true }));

    expect(result.ok).toBe(true);
    const task = getSessionCommandCenter().list(SESSION)[0];
    expect(task.prompt).toContain(`<drafted_task_plan>\n${modelPlan}\n\nNeo kept a browser window open in this chat for the user`);
    expect(task.prompt).toContain(`it was left on "东桥图书馆 · 西馆本周值班" <${URL}>`);
    expect(task.prompt).toContain('Do not navigate to it again, reload it, or fetch it with shell commands.');
    expect(spawn.mock.calls[0][0].options?.displayContent).toBe(modelPlan);
    expect(ctx.logger.info).toHaveBeenCalledWith('Delegated task told about the browser window kept for the user', { sessionId: SESSION, laneKey: 'duty' });
  });

  it('no kept window: the plan is passed as written', async () => {
    holder.registry = registryWithParkedWindow(false);

    await executeDelegateTask(args, ctx, async () => ({ allow: true }));

    const task = getSessionCommandCenter().list(SESSION)[0];
    expect(task.prompt).toContain(`<drafted_task_plan>\n${modelPlan}\n</drafted_task_plan>`);
    expect(task.prompt).not.toContain('Neo kept a browser window');
  });

  it('a prompt the host already wrapped (same-turn handoff) is not given a second note', async () => {
    holder.registry = registryWithParkedWindow(true);
    const hostPrompt = buildDelegatedTaskPrompt('好了，继续\n\nThe user is continuing the earlier browser task.', '好了，继续');

    await executeDelegateTask({ ...args, prompt: hostPrompt }, ctx, async () => ({ allow: true }));

    const task = getSessionCommandCenter().list(SESSION)[0];
    expect(task.prompt).toBe(hostPrompt);
  });
});
