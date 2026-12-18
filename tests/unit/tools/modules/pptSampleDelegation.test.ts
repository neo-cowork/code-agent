import { afterEach, expect, it, vi } from 'vitest';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { getSessionCommandCenter, resetSessionCommandCenterForTest } from '../../../../src/host/services/commandCenter/sessionCommandCenter';

const messages = vi.hoisted(() => ({ getMessages: vi.fn() }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => messages }));
const userWantsApproval = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/task/userApprovalRequest', () => ({ userWantsApproval }));
const request = '帮我做一份 8 页的季度汇报 PPT（Q3 业务回顾：营收、用户增长、产品进展、风险、Q4 计划）。先给我看 3 种不同风格的样张图，我选一个后再出完整 8 页 PPTX。';
const namedCandidates = request
  .replace('3 种不同风格', 'corporate、minimal、bold-editorial 三种风格')
  .replace('我选一个后再出完整 8 页 PPTX。', '我再决定用 minimal、corporate 还是 bold-editorial 后再出完整 8 页 PPTX。');
const delegate = '请用 delegate_task 交给后台生成样张。';
const scope = createWorkspaceScope('slides', [{ sourceId: 'project', path: '/tmp/Q3 report', role: 'primary', access: 'read_write' }]);
const ctx = {
  sessionId: 'chat', sourceMessageId: 'first', workspace: scope.primaryRoot, workspaceScope: scope,
  workingDir: scope.primaryRoot, abortSignal: new AbortController().signal,
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }, emit: vi.fn(),
} satisfies ToolContext;
const args = { title: '制作样张', short_name: '样张', lane_key: 'slides', submission_key: 'first', prompt: '用 Python 手绘三张封面', confirm_before_run: true };
const allow: CanUseToolFn = async () => ({ allow: true });
const first = { id: 'first', role: 'user', content: request };

afterEach(() => { userWantsApproval.mockReset(); vi.restoreAllMocks(); resetSessionCommandCenterForTest(); });

it('keeps the user approval decision when replacing a delegated PPT preview plan', async () => {
  messages.getMessages.mockResolvedValue([first]);
  userWantsApproval.mockResolvedValue(true);
  await executeDelegateTask({ ...args, confirm_before_run: false }, ctx, allow);
  expect(userWantsApproval).toHaveBeenCalledWith([first], args.prompt, {
    working: ctx.workingDir, project: scope.primaryRoot,
  }, ctx.sessionId, ctx.abortSignal);
  const child = getSessionCommandCenter().list('chat')[0];
  expect(child.options?.confirmBeforeRun).toBe(true);
  expect(child.prompt).toContain('frontend-slides/scripts/theme-samples.mjs');
});

it.each([
  request,
  request + delegate,
  namedCandidates,
  namedCandidates + delegate,
  request + '不要用封面做样张，请用正文页。',
  request + delegate + '不要用封面做样张，请用正文页。',
  request + '不要手绘，请用正文页。',
])('preserves PPT sample rendering on delegation: %s', async content => {
  messages.getMessages.mockResolvedValue([{ ...first, content }]);
  const center = getSessionCommandCenter();
  expect((await executeDelegateTask(args, ctx, allow)).ok).toBe(true);
  const child = center.list('chat')[0];
  expect(child.options?.pptSample?.stage).toBe('preview');
  expect(child.options?.confirmBeforeRun).toBe(true);
  const dir = child.options?.pptSample?.directory;
  expect(dir).toMatch(/Q3 report\/slides-[0-9a-f]+$/);
  expect(child.prompt).toContain(dir + '/slides.json');
  expect(child.prompt).toContain('Do not invent results');
  expect(child.prompt).toContain('Slide 2 must have a real content title');
  expect(child.prompt).toContain(`frontend-slides/scripts/theme-samples.mjs' '${dir}'`);
  expect(child.prompt).not.toContain(args.prompt);
  expect(child.prompt).not.toContain('merge-to-pptx');
});

it.each(['手绘三张封面', '生成 PPT 风格预览图', 'Render slide previews'])(
  'keeps the preview workflow for %s', async title => {
    messages.getMessages.mockResolvedValue([first]);
    await executeDelegateTask({ ...args, title }, ctx, allow);
    expect(getSessionCommandCenter().list('chat')[0].options?.pptSample?.stage).toBe('preview');
  });

it.each([
  ['自绘三张 PPT 封面', request],
  ['自绘三张 PPT 封面', request + delegate],
  ['为 Q3 汇报手绘三张 PPT 封面', request],
  ['为 Q3 汇报手绘三张 PPT 封面', request + delegate],
  ['自绘三张 PPT 封面样张', request],
  ['自绘三张 PPT 封面样张', request + delegate],
  ['生成 PPT 封面预览图', request],
  ['生成 PPT 封面预览图', request + delegate],
])('routes diverted PPT cover drawing %s (%s) to theme-samples.mjs', async (title, content) => {
  messages.getMessages.mockResolvedValue([{ ...first, content }]);
  expect((await executeDelegateTask({ ...args, title }, ctx, allow)).ok).toBe(true);
  const child = getSessionCommandCenter().list('chat')[0];
  expect(child.options?.pptSample?.stage).toBe('preview');
  expect(child.prompt).toContain('frontend-slides/scripts/theme-samples.mjs');
  expect(child.prompt).not.toContain(args.prompt);
});

it.each([
  '继续',
  '我选择了建议项：『用 minimal 合成整套 PPT』。请按该选项的语义继续；若该选项表示由我自行处理，则本轮到此为止，不要代替我执行。',
  '继续，用 delegate_task 合成选好的 minimal 风格 8 页 PPTX。',
])('uses the answered style in the same workspace for %s', async content => {
  messages.getMessages.mockResolvedValue([first]);
  const center = getSessionCommandCenter();
  await executeDelegateTask(args, ctx, allow);
  const preview = center.list('chat')[0];
  vi.spyOn(center, 'list').mockReturnValue([{ ...preview, status: 'completed' }]);
  const spawn = vi.spyOn(center, 'spawn').mockResolvedValue({ outcome: 'started', task: preview });
  messages.getMessages.mockResolvedValue([first,
    {
      role: 'assistant',
      toolCalls: [{
        id: 'style',
        name: 'AskUserQuestion',
        arguments: {
          questions: [{
            header: '风格',
            question: '请选择 PPT 风格',
            options: [
              { label: 'corporate', description: '商务浅底蓝强调' },
              { label: 'minimal(推荐)', description: '极简白底深色强调' },
              { label: 'bold-editorial', description: '深底琥珀强调' },
            ],
          }],
        },
      }],
    },
    { role: 'tool', toolResults: [{ toolCallId: 'style', success: true, output: 'User responses:\n[风格]: minimal(推荐)' }] },
    { role: 'user', content, id: 'next' }]);
  const target = content === '继续' ? args : { ...args, title: '用 minimal 风格合成 8 页 Q3 汇报 PPTX' };
  await executeDelegateTask(target, { ...ctx, sourceMessageId: 'next' }, allow);
  const input = spawn.mock.calls[0][0];
  expect(input.options?.pptSample).toEqual({ stage: 'compose', directory: preview.options?.pptSample?.directory, theme: 'minimal' });
  expect(input.prompt).toContain(`merge-to-pptx-hybrid.mjs' '${preview.options?.pptSample?.directory}' --text-only --theme minimal`);
  expect(input.prompt).not.toContain('theme-samples.mjs');
});

it.each([
  '请生成一份招聘介绍 PPT',
  '请生成招聘介绍 PPT',
  '请用 minimal 生成一份招聘介绍 PPT',
])('does not hijack a new PPT request after style selection: %s', async content => {
  messages.getMessages.mockResolvedValue([first]);
  const center = getSessionCommandCenter();
  await executeDelegateTask(args, ctx, allow);
  const preview = center.list('chat')[0];
  vi.spyOn(center, 'list').mockReturnValue([{ ...preview, status: 'completed' }]);
  const spawn = vi.spyOn(center, 'spawn').mockResolvedValue({ outcome: 'started', task: preview });
  messages.getMessages.mockResolvedValue([first,
    {
      role: 'assistant',
      toolCalls: [{
        id: 'style',
        name: 'AskUserQuestion',
        arguments: {
          questions: [{
            header: '风格',
            question: '请选择 PPT 风格',
            options: [
              { label: 'corporate', description: '商务浅底蓝强调' },
              { label: 'minimal(推荐)', description: '极简白底深色强调' },
              { label: 'bold-editorial', description: '深底琥珀强调' },
            ],
          }],
        },
      }],
    },
    { role: 'tool', toolResults: [{ toolCallId: 'style', success: true, output: 'User responses:\n[风格]: minimal(推荐)' }] },
    { role: 'user', content, id: 'new-deck' }]);
  const fresh = { ...args, title: '生成招聘介绍 PPT', submission_key: 'recruiting', prompt: '撰写招聘介绍内容并生成 PPT' };
  await executeDelegateTask(fresh, { ...ctx, sourceMessageId: 'new-deck' }, allow);
  const input = spawn.mock.calls[0][0];
  expect(input.options?.pptSample).toBeUndefined();
  expect(input.prompt).toContain('撰写招聘介绍内容并生成 PPT');
  expect(input.prompt).not.toContain('merge-to-pptx-hybrid.mjs');
});

it.each([
  '不用样张，直接做 8 页 PPTX',
  '请帮我选择合适的风格做 PPT，不要先给我看样张。',
  '我已从三张样张中选定 minimal，请合成 8 页 PPTX。',
  '看过样张，我选 minimal，请合成完整 PPTX。',
  '看过样张，我决定用 minimal，请合成完整 8 页 PPTX。',
  '请用 minimal 做 8 页 PPTX，不用先看样张。',
  '我选择了 minimal 的样张，请合成完整 PPTX。',
  '帮我做 8 页 PPTX，不用先给我看 corporate、minimal、bold-editorial 三种风格的样张。',
])(
  'preserves direct decks and enforces permission and workspace before handoff: %s', async content => {
    const center = getSessionCommandCenter();
    messages.getMessages.mockResolvedValue([first]);
    expect((await executeDelegateTask(args, ctx, async () => ({ allow: false, reason: 'denied' }))).ok).toBe(false);
    expect(await executeDelegateTask(args, { ...ctx, workspace: undefined, workspaceScope: undefined }, allow)).toMatchObject({ code: 'WORKSPACE_REQUIRED' });
    expect(center.list('chat')).toHaveLength(0);
    messages.getMessages.mockResolvedValue([{ ...first, content }]);
    await executeDelegateTask(args, ctx, allow);
    expect(center.list('chat')[0].prompt).toContain(args.prompt);
  });

it('keeps non-PPT sibling delegations and duplicate preview targets off the PPT sample plan', async () => {
  const multiRequest = `帮我同时做 Q4 预算 Excel 表，并${request}`;
  messages.getMessages.mockResolvedValue([{ ...first, content: multiRequest }]);
  const center = getSessionCommandCenter();
  const excelArgs = {
    title: '制作预算表',
    short_name: '预算表',
    lane_key: 'budget-xlsx',
    submission_key: 'budget-1',
    prompt: '生成 Q4 预算 Excel 文件 budget.xlsx，后续供季度汇报 PPT 使用',
    confirm_before_run: true,
  };
  expect((await executeDelegateTask(excelArgs, ctx, allow)).ok).toBe(true);
  expect((await executeDelegateTask(args, ctx, allow)).ok).toBe(true);
  const [excelTask, pptTask] = center.list('chat');
  expect(excelTask.options?.pptSample).toBeUndefined();
  expect(excelTask.prompt).toContain(excelArgs.prompt);
  expect(excelTask.prompt).not.toContain('theme-samples.mjs');
  expect(pptTask.options?.pptSample?.stage).toBe('preview');
  expect(pptTask.prompt).toContain('frontend-slides/scripts/theme-samples.mjs');

  vi.spyOn(center, 'list').mockReturnValue([excelTask, { ...pptTask, status: 'running' }]);
  const spawn = vi.spyOn(center, 'spawn').mockResolvedValue({ outcome: 'started', task: pptTask });
  expect((await executeDelegateTask({
    ...args,
    title: '补充风格参考',
    short_name: '参考图',
    lane_key: 'slides-extra',
    submission_key: 'second',
    prompt: '整理额外封面参考',
  }, ctx, allow)).ok).toBe(true);
  const secondInput = spawn.mock.calls[0][0];
  expect(secondInput.options?.pptSample).toBeUndefined();
  expect(secondInput.prompt).toContain('整理额外封面参考');
  expect(secondInput.prompt).not.toContain('theme-samples.mjs');
});

it.each([
  ['清洗季度数据', '整理营收和用户数据，供 PPT 使用'],
  ['启动本地预览服务', '在本地启动预览服务'],
  ['查找 PPT 封面素材', '收集三种风格的封面素材'],
  ['整理 PPT 样张所需数据', '为生成 PPT 样张图清洗数据'],
  ['收集参考样张', '查找竞品的 PPT 样张'],
  ['制作网站封面', '为网站设计新版封面'],
  ['制作网站样张', '生成官网首页视觉样张'],
  ['制作网站封面样张', '生成网站新版封面样张'],
  ['生成三张小说封面', '为连载小说绘制三张风格封面'],
  ['生成三张小说封面预览图', '为小说生成三张封面预览图'],
  ['Draw three novel covers', 'Draw three cover options for the novel'],
  ['Start slide preview server', 'Serve the theme previews locally'],
])('keeps %s intact before the actual PPT sample delegation', async (title, prompt) => {
  messages.getMessages.mockResolvedValue([{ ...first, content: title + '，同时' + request + delegate }]);
  const sibling = { ...args, title, short_name: title, lane_key: 'ppt-support', submission_key: 'support', prompt };
  expect((await executeDelegateTask(sibling, ctx, allow)).ok).toBe(true);
  const center = getSessionCommandCenter();
  const support = center.list('chat')[0];
  vi.spyOn(center, 'list').mockReturnValue([{ ...support, status: 'running' }]);
  const spawn = vi.spyOn(center, 'spawn').mockResolvedValue({ outcome: 'started', task: support });
  expect((await executeDelegateTask({
    ...args, title: '生成 Q3 季度汇报 PPT 的 3 种风格样张图', short_name: '样张生成', lane_key: 'q3-ppt-samples',
  }, ctx, allow)).ok).toBe(true);
  const samples = spawn.mock.calls[0][0];
  expect.soft(support.options?.pptSample).toBeUndefined();
  expect.soft(support.options?.displayContent).toContain(prompt);
  expect.soft(support.prompt).not.toContain('theme-samples.mjs');
  expect.soft(samples.options?.pptSample?.stage).toBe('preview');
  expect(samples.prompt).toContain('frontend-slides/scripts/theme-samples.mjs');
});
