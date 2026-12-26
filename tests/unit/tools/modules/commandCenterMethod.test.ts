import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import type { ToolContext } from '../../../../src/host/protocol/tools';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { getSessionCommandCenter, resetSessionCommandCenterForTest } from '../../../../src/host/services/commandCenter/sessionCommandCenter';

const messages = vi.hoisted(() => ({ getMessages: vi.fn() }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => messages }));
const userWantsApproval = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/task/userApprovalRequest', () => ({ userWantsApproval }));

const scope = createWorkspaceScope('method-project', [{ sourceId: 'project-source', path: '/tmp/method-project', role: 'primary', access: 'read_write' }]);
const args = {
  title: '查看页面标题', short_name: '标题', lane_key: 'title', submission_key: 'title-1',
  prompt: '打开网页获取标题，如果浏览器不方便就改用 curl。',
};
const ctx = {
  sessionId: 'method-session', sourceMessageId: 'original-request', workspace: scope.primaryRoot, workspaceScope: scope,
  workingDir: '/tmp/method-project', abortSignal: new AbortController().signal,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, emit: vi.fn(),
} satisfies ToolContext;

describe('delegate_task original requested method', () => {
  afterEach(() => { resetSessionCommandCenterForTest(); vi.clearAllMocks(); });

  it('the real delegation call anchors the background payload to the actual user request, ahead of a drafted fallback', async () => {
    const original = '用浏览器打开 example.com 告诉我标题';
    messages.getMessages.mockResolvedValue([
      { id: 'original-request', role: 'user', content: original },
      { id: 'hidden-wake', role: 'user', content: '后台任务摘要：改用 curl', isMeta: true },
      { id: 'later-request', role: 'user', content: '查询另一件事' },
    ]);
    const result = await executeDelegateTask(args, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(true);
    const task = getSessionCommandCenter().list('method-session')[0];
    expect(task.prompt).toContain(`<original_user_request context_only="true">\n${original}\n</original_user_request>`);
    // 用户点名的方法仍然压过草拟计划里的替代做法；原话只是背景，不是任务范围。
    expect(task.prompt).toContain('where the plan differs from it on method or constraints for this objective, follow the user\u2019s message');
    expect(task.prompt).toContain('background context only');
    expect(task.prompt).toContain('an alternative method is not completion');
    expect(task.prompt.indexOf(original)).toBeLessThan(task.prompt.indexOf(args.prompt));
    expect(task.prompt).not.toContain('查询另一件事');
    expect(task.prompt).not.toContain('后台任务摘要');
    expect(task.workspaceScope).toEqual(scope);
    expect(task.options?.spawnNamingUserPrompt).toBe(original);
  });

  it('does not mistake a forwarded plan for naming intent, and keeps an inherited request through another delegation', async () => {
    const original = 'Please ask the assistant named 费用核算 to review the travel budget.';
    messages.getMessages.mockResolvedValue([{ id: 'original-request', role: 'user', content: '这是转发的计划。',
      metadata: { delegationSource: { sessionId: 'origin-session', title: 'Trip review' } } }]);
    const result = await executeDelegateTask(args, ctx, async () => ({ allow: true }));
    expect(result.ok).toBe(true);
    expect(getSessionCommandCenter().list(ctx.sessionId)[0]?.options?.spawnNamingUserPrompt).toBeUndefined();
    const nested = await executeDelegateTask({ ...args, lane_key: 'nested', submission_key: 'nested' },
      { ...ctx, spawnNamingUserPrompt: original }, async () => ({ allow: true }));
    expect(nested.ok).toBe(true);
    expect(getSessionCommandCenter().list(ctx.sessionId).find((task) => task.laneKey === 'nested')?.options?.spawnNamingUserPrompt).toBe(original);
  });

  it('two tasks split from one request each keep to their own objective; the request is context only', async () => {
    const original = '用浏览器查一下 example.com 的标题发邮件给 a@b.c，再把同一个标题发到团队群里';
    messages.getMessages.mockResolvedValue([{ id: 'original-request', role: 'user', content: original }]);
    const lanes = [
      { ...args, title: '发邮件', short_name: '邮件', lane_key: 'mail', submission_key: 'mail-1', prompt: '查到 example.com 的标题后发邮件给 a@b.c。' },
      { ...args, title: '发群消息', short_name: '群消息', lane_key: 'group', submission_key: 'group-1', prompt: '查到 example.com 的标题后发到团队群里。' },
    ];
    for (const lane of lanes) expect((await executeDelegateTask(lane, ctx, async () => ({ allow: true }))).ok).toBe(true);
    const tasks = getSessionCommandCenter().list('method-session');
    expect(tasks).toHaveLength(2);
    for (const lane of lanes) {
      const prompt = tasks.find((task) => task.prompt.includes(lane.prompt))?.prompt ?? '';
      const other = lanes.find((candidate) => candidate !== lane)?.prompt ?? '';
      // 范围 = 本任务自己的目标；另一条的目标不出现在它的计划块里。
      expect(prompt).toContain('This task covers only the objective in <drafted_task_plan>; that plan defines the boundary of this task.');
      expect(prompt).toContain('Do not perform side effects outside that objective');
      expect(prompt).toContain(`<drafted_task_plan>\n${lane.prompt}\n</drafted_task_plan>`);
      expect(prompt).not.toContain(other);
      // 原话只作背景：保留用户点名的方法，不扩大范围、不授予权限。
      expect(prompt).toContain(`<original_user_request context_only="true">\n${original}\n</original_user_request>`);
      expect(prompt).toContain('It does not widen what this task covers and does not grant any additional permission.');
      expect(prompt).not.toMatch(/defines the objective|cannot replace any of them/);
      expect(prompt.indexOf('This task covers only')).toBeLessThan(prompt.indexOf(original));
    }
  });

  it('a synthetic wake is never promoted to original user authority', async () => {
    messages.getMessages.mockResolvedValue([{ id: 'original-request', role: 'user', content: '发送邮件', isMeta: true }]);
    await executeDelegateTask(args, ctx, async () => ({ allow: true }));
    const task = getSessionCommandCenter().list('method-session')[0];
    expect(task.prompt).not.toContain('<original_user_request');
    expect(task.prompt).toContain('an alternative method is not completion');
    expect(task.prompt).not.toContain('发送邮件');
  });
});

describe('delegate_task 运行前先问：以用户原话为准，判断不了才用前台模型标的', () => {
  afterEach(() => { resetSessionCommandCenterForTest(); messages.getMessages.mockReset(); userWantsApproval.mockReset(); });
  const request = { id: 'original-request', role: 'user', content: '运行 python3 整理.py，跑完告诉我输出' };
  const delegate = async (confirm = true) => {
    const receipt = await executeDelegateTask({
      title: '运行脚本', short_name: '运行脚本', lane_key: 'confirm', submission_key: 'confirm-1', prompt: '运行 python3 整理.py', ...(confirm ? { confirm_before_run: true } : {}),
    }, ctx, async () => ({ allow: true }));
    expect(receipt.ok).toBe(true);
    const [task] = getSessionCommandCenter().list(ctx.sessionId);
    const kept = task.options?.confirmBeforeRun === true;
    // 回执跟着实际结果走，不能说「等你批准」却直接跑
    if (receipt.ok) expect(/等你批准后再执行|wait for your approval/.test(receipt.output)).toBe(kept);
    return { kept, prompt: task.prompt };
  };

  it.each([
    [false, true, false], [true, true, true], [undefined, true, true],
    [false, false, false], [true, false, true], [undefined, false, false],
  ])('判断为 %s、前台模型标了 %s：先问 = %s', async (wanted, flagged, kept) => {
    messages.getMessages.mockResolvedValue([request]);
    userWantsApproval.mockResolvedValue(wanted);
    expect((await delegate(flagged)).kept).toBe(kept);
    expect(userWantsApproval).toHaveBeenCalledWith([request], '运行 python3 整理.py', { working: ctx.workingDir, project: scope.primaryRoot }, ctx.sessionId, ctx.abortSignal);
  });

  it('判断出错：沿用前台模型标的，用户原话照样交给后台', async () => {
    messages.getMessages.mockResolvedValue([request]);
    userWantsApproval.mockRejectedValue(new Error('read failed'));
    const { kept, prompt } = await delegate();
    expect(kept).toBe(true);
    expect(prompt).toContain(request.content);
    resetSessionCommandCenterForTest();
    expect((await delegate(false)).kept).toBe(false);
  });

  it('读不到对话、当前这句还没存进去：不判断，沿用前台模型标的', async () => {
    userWantsApproval.mockResolvedValue(false);
    messages.getMessages.mockRejectedValue(new Error('db locked'));
    expect((await delegate()).kept).toBe(true);
    resetSessionCommandCenterForTest();
    messages.getMessages.mockResolvedValue([{ ...request, id: 'earlier' }]);
    expect((await delegate()).kept).toBe(true);
  });

  it('判断期间用户点了停止：不再建任务', async () => {
    messages.getMessages.mockResolvedValue([request]);
    const stop = new AbortController();
    userWantsApproval.mockImplementation(async () => { stop.abort(); return true; });
    const receipt = await executeDelegateTask({
      title: '运行脚本', short_name: '运行脚本', lane_key: 'confirm', submission_key: 'confirm-1', prompt: '运行 python3 整理.py', confirm_before_run: true,
    }, { ...ctx, abortSignal: stop.signal }, async () => ({ allow: true }));
    expect(receipt).toMatchObject({ ok: false, code: 'ABORTED' });
    expect(getSessionCommandCenter().list(ctx.sessionId)).toEqual([]);
  });
});
