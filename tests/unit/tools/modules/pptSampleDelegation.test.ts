import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgentOrchestrator } from '../../../../src/host/agent/agentOrchestrator';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { recordDeclareDeliverables } from '../../../../src/host/agent/runtime/declareDeliverablesGate';
import { ContextHealthState } from '../../../../src/host/agent/runtime/contextHealthState';
import { ControlState } from '../../../../src/host/agent/runtime/controlState';
import { runDeliverableDiskCheckGate } from '../../../../src/host/agent/runtime/deliverableDiskCheck';
import { settleForegroundToolDenial } from '../../../../src/host/agent/runtime/foregroundDenialHandoff';
import { reconcileFinalOutputs } from '../../../../src/host/agent/runtime/requestedOutputs';
import { RunStatsState } from '../../../../src/host/agent/runtime/runStatsState';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { resolveBackgroundRunCompletion } from '../../../../src/host/task/backgroundRunFinish';
import type { Message } from '../../../../src/shared/contract';
import { PPT_NAMED_DECK_NOT_MADE, PPT_PREVIEW_ONLY_NOTE } from '../../../../src/shared/i18n/pptPreviewTurn';
import type { CanUseToolFn, ToolContext } from '../../../../src/host/protocol/tools';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import { executeDelegateTask } from '../../../../src/host/tools/modules/commandCenter/sessionCommandCenter';
import { getSessionCommandCenterTurnRulesForPrompt } from '../../../../src/host/app/sessionCommandCenterBrain';
import { chatInputEn, chatInputZh } from '../../../../src/renderer/i18n/chatInput';
import { getSessionCommandCenter, resetSessionCommandCenterForTest, type SessionCommandTask } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { createForegroundWake, type ForegroundWakeDependencies } from '../../../../src/host/services/commandCenter/foregroundWake';
import { addAndPersistMessage } from '../../../../src/host/agent/runtime/contextAssembly/systemContextStack';
import { getTaskDeliveryFailure } from '../../../../src/host/task/taskDeliveryVerdict';

const messages = vi.hoisted(() => ({ getMessages: vi.fn() }));
vi.mock('../../../../src/host/services/infra/sessionManager', () => ({ getSessionManager: () => messages }));
const ui = vi.hoisted(() => ({ locale: 'zh' }));
vi.mock('../../../../src/host/services/commandCenter/sessionTaskResultLocale', () => ({ resolveSessionTaskResultLocale: () => ui.locale }));
vi.mock('../../../../src/host/config/hostUiLocale', async (original) => ({
  ...await original<typeof import('../../../../src/host/config/hostUiLocale')>(),
  getHostUiLocale: () => ui.locale,
}));
const userWantsApproval = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/task/userApprovalRequest', () => ({ userWantsApproval }));
// The model boundary: the quick model that says which PPT step a delegated task is.
const judge = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/model/quickModel', async (original) => ({
  ...await original<typeof import('../../../../src/host/model/quickModel')>(),
  quickTask: judge,
}));
const answer = (content: string) => ({ success: true, content, provider: 'test', model: 'judge' });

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
const inJson = (text: string) => JSON.stringify(text).slice(1, -1);
const judged = (call = 0): string => judge.mock.calls[call][0];
/** The wake's message: the samples of `directory`, then the one style question, then its answer. */
const styleAnswer = (directory = ''): Message[] => [
  {
    id: 'ask', role: 'assistant', timestamp: 2,
    content: ['corporate', 'minimal', 'bold-editorial'].map(t => `![${t}](<${directory}/theme-samples/${t}.png>)`).join('\n\n'),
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
  { id: 'answer', role: 'tool', content: '', timestamp: 3, toolResults: [{ toolCallId: 'style', success: true, output: 'User responses:\n[风格]: minimal(推荐)' }] },
];

beforeEach(() => { ui.locale = 'zh'; judge.mockResolvedValue(answer('PREVIEW')); });
afterEach(() => {
  userWantsApproval.mockReset(); judge.mockReset(); vi.clearAllMocks(); vi.restoreAllMocks(); resetSessionCommandCenterForTest();
});

/** Runs the preview delegation, completes it and answers the style question; the next user turn is `content`. */
async function afterChoice(content: string) {
  messages.getMessages.mockResolvedValue([first]);
  const center = getSessionCommandCenter();
  await executeDelegateTask(args, ctx, allow);
  const preview = center.list('chat')[0];
  vi.spyOn(center, 'list').mockReturnValue([{ ...preview, status: 'completed' }]);
  const spawn = vi.spyOn(center, 'spawn').mockResolvedValue({ outcome: 'started', task: preview });
  messages.getMessages.mockResolvedValue([first, ...styleAnswer(preview.options?.pptSample?.directory), { role: 'user', content, id: 'next' }]);
  judge.mockClear();
  return { preview, spawn, directory: preview.options?.pptSample?.directory };
}

it('keeps the user approval decision when replacing a delegated PPT preview plan', async () => {
  messages.getMessages.mockResolvedValue([first]);
  userWantsApproval.mockResolvedValue(true);
  const outputs = [{ format: 'png' }, { format: 'png' }, { format: 'png' }];
  await executeDelegateTask({ ...args, outputs, confirm_before_run: false }, ctx, allow);
  expect(userWantsApproval).toHaveBeenCalledWith([first], args.prompt, {
    working: ctx.workingDir, project: scope.primaryRoot,
  }, ctx.sessionId, ctx.abortSignal);
  const child = getSessionCommandCenter().list('chat')[0];
  expect(child.options?.confirmBeforeRun).toBe(true);
  expect(child.options?.requestedOutputs).toEqual({
    hostOwned: true, inputs: [],
    outputs: ['corporate', 'minimal', 'bold-editorial'].map(theme => ({
      format: 'png', file: path.join(child.options!.pptSample!.directory, 'theme-samples', `${theme}.png`),
    })),
  });
  expect(child.prompt).toContain('frontend-slides/scripts/theme-samples.mjs');
});

const divertedTitles = [
  '制作样张', '手绘三张封面', '自绘三张 PPT 封面', '为 Q3 汇报手绘三张 PPT 封面', '自绘三张 PPT 封面样张',
  '生成 PPT 封面预览图', '自绘三张 PPT 封面作为样张', '手绘三张 PPT 封面供用户选择', 'Render slide previews',
];
it.each([
  ...divertedTitles.flatMap(title => [[title, request], [title, request + delegate]]),
  ...[namedCandidates, namedCandidates + delegate, request + '不要用封面做样张，请用正文页。', request + delegate + '不要用封面做样张，请用正文页。', request + '不要手绘，请用正文页。']
    .map(content => [args.title, content]),
])('preserves PPT sample rendering on delegation: %s / %s', async (title, content) => {
  messages.getMessages.mockResolvedValue([{ ...first, content }]);
  const center = getSessionCommandCenter();
  const receipt = await executeDelegateTask({ ...args, title }, ctx, allow);
  expect(receipt.ok).toBe(true);
  // The foreground keeps its drafted plan in history, so the receipt says what runs instead.
  expect(receipt.meta?.modelGuidance).toContain('replaced the drafted plan with the packaged preview');
  expect(receipt.meta?.modelGuidance).toContain('corporate, minimal and bold-editorial');
  // Every wording reaches the judge whole: the user's words, the task title and the model's drawing plan.
  expect(judge).toHaveBeenCalledTimes(1);
  for (const text of [content, title, args.prompt]) expect(judged()).toContain(inJson(text));
  expect(judged()).not.toContain('"earlier"');
  const child = center.list('chat')[0];
  expect(child.options?.pptSample?.stage).toBe('preview');
  expect(child.options?.confirmBeforeRun).toBe(true);
  const dir = child.options?.pptSample?.directory;
  expect(dir).toMatch(/Q3 report\/slides-[0-9a-f]+$/);
  expect(child.prompt).toContain(dir + '/slides.json');
  expect(child.prompt).toContain('Do not invent results');
  expect(child.prompt).toContain('Slide 2 must cover the first topic the user listed');
  expect(child.prompt).toContain('They never mention missing data or later replacement');
  expect(child.prompt).toContain(`frontend-slides/scripts/theme-samples.mjs' '${dir}'`);
  expect(child.prompt).not.toContain(args.prompt);
  expect(child.prompt).not.toContain('merge-to-pptx');
  expect(child.options?.displayContent).not.toContain(args.prompt);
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
  const content = title + '，同时' + request + delegate;
  messages.getMessages.mockResolvedValue([{ ...first, content }]);
  judge.mockResolvedValueOnce(answer('OTHER'));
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
  for (const text of [content, title, prompt]) expect(judged(0)).toContain(inJson(text));
  expect.soft(support.options?.pptSample).toBeUndefined();
  expect.soft(support.options?.displayContent).toContain(prompt);
  expect.soft(support.prompt).not.toContain('theme-samples.mjs');
  expect.soft(samples.options?.pptSample?.stage).toBe('preview');
  expect(samples.prompt).toContain('frontend-slides/scripts/theme-samples.mjs');
});

it('reuses the open preview when another task of the same request is judged a preview', async () => {
  messages.getMessages.mockResolvedValue([first]);
  const center = getSessionCommandCenter();
  await executeDelegateTask(args, ctx, allow);
  const preview = center.list('chat')[0];
  vi.spyOn(center, 'list').mockReturnValue([{ ...preview, status: 'running' }]);
  const spawn = vi.spyOn(center, 'spawn');
  const result = await executeDelegateTask({ ...args, title: '生成 minimal 风格样张', submission_key: 'second', prompt: '用 Python 再画一张 minimal 封面' }, ctx, allow);
  expect(result.ok).toBe(true);
  expect(result.meta?.modelGuidance).toContain('packaged preview');
  expect(spawn).not.toHaveBeenCalled();
  expect(result.meta?.sessionTask).toMatchObject({ outcome: 'reused', tasks: [expect.objectContaining({ shortName: preview.shortName })] });
  expect(ctx.logger.info).toHaveBeenCalledWith('PPT delegation', { taskId: preview.id, stage: 'preview', reused: true });
});

const noAnswer = [
  ['times out', () => judge.mockResolvedValue({ success: false, error: 'timeout', failureReason: 'transport_error' }), 'transport_error'],
  ['answers off the list', () => judge.mockResolvedValue(answer('Probably PREVIEW')), 'unrecognized_answer'],
  ['throws', () => judge.mockRejectedValue(new Error('network down')), 'judge_error: Error: network down'],
] as const;
it.each([request, request + delegate].flatMap(content => noAnswer.map(([mode, arrange, reason]) => [mode, content, arrange, reason] as const)))(
  'starts neither the drafted drawing nor the preview when the judge %s: %s', async (_mode, content, arrange, reason) => {
    messages.getMessages.mockResolvedValue([{ ...first, content }]);
    arrange();
    const spawn = vi.spyOn(getSessionCommandCenter(), 'spawn');
    const result = await executeDelegateTask(args, ctx, allow);
    expect(result).toMatchObject({ ok: false, code: 'PPT_STEP_UNRESOLVED', error: expect.stringContaining('style preview could not start safely') });
    expect(judge).toHaveBeenCalledTimes(2);
    expect(spawn).not.toHaveBeenCalled();
    expect(getSessionCommandCenter().list('chat')).toHaveLength(0);
    expect(ctx.logger.warn).toHaveBeenCalledWith('PPT step judge gave no answer; not starting the delegation', { reason: expect.stringContaining(reason) });
  });

it('asks the judge once more after a failed answer', async () => {
  messages.getMessages.mockResolvedValue([first]);
  judge.mockResolvedValueOnce({ success: false, error: 'timeout', failureReason: 'transport_error' });
  await executeDelegateTask(args, ctx, allow);
  expect(judge).toHaveBeenCalledTimes(2);
  const child = getSessionCommandCenter().list('chat')[0];
  expect(child.options?.pptSample?.stage).toBe('preview');
  expect(child.prompt).not.toContain(args.prompt);
});

it('gives each deck of one message its own preview', async () => {
  messages.getMessages.mockResolvedValue([{ ...first, content: '帮我做两份 PPT：Q3 汇报和招聘介绍，各先给我看 3 种不同风格的样张图，我选一个后再出完整 PPTX。' }]);
  const center = getSessionCommandCenter();
  await executeDelegateTask(args, ctx, allow);
  const q3 = center.list('chat')[0];
  vi.spyOn(center, 'list').mockReturnValue([{ ...q3, status: 'running' }]);
  const spawn = vi.spyOn(center, 'spawn').mockResolvedValue({ outcome: 'started', task: q3 });
  await executeDelegateTask({ ...args, title: '生成招聘介绍 PPT 的 3 种风格样张', lane_key: 'recruiting-samples', submission_key: 'recruiting' }, ctx, allow);
  expect(spawn).toHaveBeenCalledTimes(1);
  const recruiting = spawn.mock.calls[0][0].options?.pptSample;
  expect(recruiting?.stage).toBe('preview');
  expect(recruiting?.directory).toMatch(/Q3 report\/slides-[0-9a-f]+$/);
  expect(recruiting?.directory).not.toBe(q3.options?.pptSample?.directory);
});

it('renders a deck the foreground already prepared without rewriting it', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ppt-prepared-')));
  try {
    const deck = path.join(root, 'Q3 deck');
    mkdirSync(deck);
    writeFileSync(path.join(deck, 'slides.json'), JSON.stringify([{ index: 1, layout: 'cover', title: 'Q3' }, { index: 2, layout: 'content', title: '营收' }]));
    const prepared = createWorkspaceScope('slides', [{ sourceId: 'project', path: root, role: 'primary', access: 'read_write' }]);
    messages.getMessages.mockResolvedValue([first]);
    await executeDelegateTask({ ...args, prompt: `只渲染 ${deck}/slides.json 的三种风格样张，不要改内容` },
      { ...ctx, workspace: prepared.primaryRoot, workspaceScope: prepared, workingDir: prepared.primaryRoot }, allow);
    const child = getSessionCommandCenter().list('chat')[0];
    expect(child.options?.pptSample).toEqual({ stage: 'preview', directory: deck, prepared: true });
    expect(child.prompt).toContain(`${deck}/slides.json is already prepared. Keep it unchanged.`);
    expect(child.prompt).toContain(`frontend-slides/scripts/theme-samples.mjs' '${deck}'`);
    expect(child.prompt).not.toContain('First use Write');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('does not ask the judge outside PPT requests', async () => {
  messages.getMessages.mockResolvedValue([{ ...first, content: '帮我整理 Q4 预算并做成 Excel 表' }]);
  await executeDelegateTask({ ...args, title: '制作预算表', prompt: '生成 budget.xlsx' }, ctx, allow);
  expect(judge).not.toHaveBeenCalled();
  expect(getSessionCommandCenter().list('chat')[0].prompt).toContain('生成 budget.xlsx');
});

it.each([
  '继续',
  '我选择了建议项：『用 minimal 合成整套 PPT』。请按该选项的语义继续；若该选项表示由我自行处理，则本轮到此为止，不要代替我执行。',
  '继续，用 delegate_task 合成选好的 minimal 风格 8 页 PPTX。',
  chatInputEn.chatInput.iactChipConfirmation.replace('{label}', 'Build the full slide deck in the minimal style'),
])('uses the answered style in the same workspace for %s', async content => {
  const { spawn, directory } = await afterChoice(content);
  judge.mockResolvedValue(answer('COMPOSE'));
  const target = { ...args, title: '用 minimal 风格合成 8 页 Q3 汇报 PPTX', prompt: '用 python-pptx 自己排版 8 页' };
  const receipt = await executeDelegateTask(target, { ...ctx, sourceMessageId: 'next' }, allow);
  expect(receipt.meta?.modelGuidance).toContain('replaced the drafted plan with the packaged merge of this deck in the minimal theme');
  // The judge is told which style the user answered; the host, not the judge, supplies it to the merge.
  expect(judged()).toContain(`"earlier":{"request":"${inJson(request)}","choice":"minimal"}`);
  for (const text of [content, target.title, target.prompt]) expect(judged()).toContain(inJson(text));
  const input = spawn.mock.calls[0][0];
  expect(input.options?.pptSample).toEqual({ stage: 'compose', directory, theme: 'minimal' });
  expect(input.prompt).toContain(`merge-to-pptx-hybrid.mjs' '${directory}' --text-only --theme minimal --output '${directory}/${path.basename(directory ?? '')}.pptx'`);
  expect(input.prompt).not.toContain('theme-samples.mjs');
  expect(input.prompt).not.toContain(target.prompt);
  expect(input.prompt).not.toContain('backgrounds were skipped');
});

it('composes in the recommended style when the user leaves the pick to Neo', async () => {
  const { spawn, directory } = await afterChoice('继续');
  const [ask, chosen] = structuredClone(styleAnswer(directory));
  (ask.toolCalls![0].arguments.questions as Array<{ options: object[] }>)[0].options.push({ label: '直接做（用推荐风格）', description: '不用选，直接出整套' });
  chosen.toolResults![0].output = 'User responses:\n[风格]: 直接做（用推荐风格）';
  messages.getMessages.mockResolvedValue([first, ask, chosen, { role: 'user', content: '继续', id: 'next' }]);
  judge.mockResolvedValue(answer('COMPOSE'));
  await executeDelegateTask({ ...args, title: '合成整套 PPT' }, { ...ctx, sourceMessageId: 'next' }, allow);
  expect(spawn.mock.calls[0][0].options?.pptSample).toEqual({ stage: 'compose', directory, theme: 'minimal' });
});

it.each([
  ['请生成一份招聘介绍 PPT', 'OTHER'],
  ['请用 minimal 生成一份招聘介绍 PPT', 'OTHER'],
  ['继续，但改用 corporate 风格合成', 'COMPOSE'],
  ['Continue, but use Bold Editorial instead', 'COMPOSE'],
])('does not hijack %s after style selection (judge %s)', async (content, step) => {
  const { spawn } = await afterChoice(content);
  judge.mockResolvedValue(answer(step));
  const fresh = { ...args, title: '生成招聘介绍 PPT', submission_key: 'recruiting', prompt: '撰写招聘介绍内容并生成 PPT' };
  await executeDelegateTask(fresh, { ...ctx, sourceMessageId: 'next' }, allow);
  const input = spawn.mock.calls[0][0];
  expect(input.options?.pptSample).toBeUndefined();
  expect(input.prompt).toContain('撰写招聘介绍内容并生成 PPT');
  expect(input.prompt).not.toContain('merge-to-pptx-hybrid.mjs');
});

it('does not compose without a completed preview and an answered style question', async () => {
  messages.getMessages.mockResolvedValue([{ ...first, content: '我已从三张样张中选定 minimal，请合成 8 页 PPTX。' }]);
  judge.mockResolvedValue(answer('COMPOSE'));
  expect(await executeDelegateTask(args, ctx, allow)).toMatchObject({ ok: false, code: 'PPT_STEP_UNRESOLVED' });
  // Without an answered style question COMPOSE is not offered, and answering it anyway counts as no answer.
  expect(judged()).not.toContain('"earlier"');
  expect(judged()).toContain('Answer with exactly one word: PREVIEW or OTHER.');
  expect(ctx.logger.warn).toHaveBeenCalledWith('PPT step judge gave no answer; not starting the delegation', { reason: 'unrecognized_answer: COMPOSE' });
  expect(getSessionCommandCenter().list('chat')).toHaveLength(0);
});

it('composes the preview whose samples the answered question showed, not the newest one', async () => {
  messages.getMessages.mockResolvedValue([{ ...first, content: '帮我做两份 PPT：Q3 汇报和招聘介绍，各先给我看 3 种不同风格的样张图，我选一个后再出完整 PPTX。' }]);
  const center = getSessionCommandCenter();
  await executeDelegateTask(args, ctx, allow);
  await executeDelegateTask({ ...args, title: '生成招聘介绍 PPT 的 3 种风格样张', lane_key: 'recruiting-samples', submission_key: 'recruiting' }, ctx, allow);
  const [q3, recruiting] = center.list('chat');
  const q3Dir = q3.options?.pptSample?.directory;
  expect(recruiting.options?.pptSample?.directory).not.toBe(q3Dir);
  vi.spyOn(center, 'list').mockReturnValue([{ ...q3, status: 'completed' }, { ...recruiting, status: 'completed' }]);
  const spawn = vi.spyOn(center, 'spawn').mockResolvedValue({ outcome: 'started', task: q3 });
  messages.getMessages.mockResolvedValue([first, ...styleAnswer(q3Dir), { role: 'user', content: '继续', id: 'next' }]);
  judge.mockResolvedValue(answer('COMPOSE'));
  await executeDelegateTask({ ...args, title: '用 minimal 合成 Q3 汇报', submission_key: 'compose' }, { ...ctx, sourceMessageId: 'next' }, allow);
  expect(spawn.mock.calls[0][0].options?.pptSample).toEqual({ stage: 'compose', directory: q3Dir, theme: 'minimal' });
});

it.each([request, request + delegate])('prepares a proper deck instead of sampling a cover-only slides.json: %s', async content => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ppt-cover-only-')));
  try {
    const deck = path.join(root, 'Q3 deck');
    mkdirSync(deck);
    const cover = JSON.stringify([{ index: 1, layout: 'cover', title: 'Q3 业务回顾' }]);
    writeFileSync(path.join(deck, 'slides.json'), cover);
    const scoped = createWorkspaceScope('slides', [{ sourceId: 'project', path: root, role: 'primary', access: 'read_write' }]);
    messages.getMessages.mockResolvedValue([{ ...first, content }]);
    await executeDelegateTask({ ...args, prompt: `只渲染 ${deck}/slides.json 的三种风格样张，用 Python 手绘三张封面` },
      { ...ctx, workspace: scoped.primaryRoot, workspaceScope: scoped, workingDir: scoped.primaryRoot }, allow);
    const child = getSessionCommandCenter().list('chat')[0];
    const job = child.options?.pptSample;
    expect(job).toMatchObject({ stage: 'preview', source: `${deck}/slides.json` });
    expect(job?.directory).toMatch(new RegExp(`^${root}/slides-[0-9a-f]+$`));
    expect(child.prompt).toContain(`First use Write to prepare ${job?.directory}/slides.json`);
    expect(child.prompt).toContain(`Start from the slides in ${deck}/slides.json and keep that file unchanged.`);
    expect(child.prompt).toContain(`theme-samples.mjs' '${job?.directory}'`);
    expect(child.prompt).not.toContain('is already prepared');
    expect(child.prompt).not.toContain('用 Python 手绘三张封面');
    expect(readFileSync(path.join(deck, 'slides.json'), 'utf8')).toBe(cover);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('delivers a prepared slide-deck folder under the name the merge script writes', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ppt-slide-deck-')));
  try {
    const deck = path.join(root, 'Q3', 'slide-deck');
    mkdirSync(deck, { recursive: true });
    writeFileSync(path.join(deck, 'slides.json'), JSON.stringify([{ index: 1, layout: 'cover', title: 'Q3' }, { index: 2, layout: 'content', title: '营收' }]));
    const scoped = createWorkspaceScope('slides', [{ sourceId: 'project', path: root, role: 'primary', access: 'read_write' }]);
    const scopedCtx = { ...ctx, workspace: scoped.primaryRoot, workspaceScope: scoped, workingDir: scoped.primaryRoot };
    messages.getMessages.mockResolvedValue([first]);
    const center = getSessionCommandCenter();
    await executeDelegateTask({ ...args, prompt: `只渲染 ${deck}/slides.json 的三种风格样张` }, scopedCtx, allow);
    const preview = center.list('chat')[0];
    expect(preview.options?.pptSample).toEqual({ stage: 'preview', directory: deck, prepared: true });
    vi.spyOn(center, 'list').mockReturnValue([{ ...preview, status: 'completed' }]);
    const spawn = vi.spyOn(center, 'spawn').mockResolvedValue({ outcome: 'started', task: preview });
    messages.getMessages.mockResolvedValue([first, ...styleAnswer(deck), { role: 'user', content: '继续', id: 'next' }]);
    judge.mockResolvedValue(answer('COMPOSE'));
    await executeDelegateTask({ ...args, submission_key: 'compose' }, { ...scopedCtx, sourceMessageId: 'next' }, allow);
    const plan = spawn.mock.calls[0][0].prompt;
    expect(plan).toContain(`--text-only --theme minimal --output '${deck}/Q3.pptx'`);
    expect(plan).toContain(`[PPTX](<${deck}/Q3.pptx>)`);
    expect(plan).not.toContain('slide-deck.pptx');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  '不用样张，直接做 8 页 PPTX',
  '请用 minimal 做 8 页 PPTX，不用先看样张。',
  '帮我做 8 页 PPTX，不用先给我看 corporate、minimal、bold-editorial 三种风格的样张。',
])(
  'preserves direct decks and enforces permission and workspace before handoff: %s', async content => {
    const center = getSessionCommandCenter();
    messages.getMessages.mockResolvedValue([first]);
    expect((await executeDelegateTask(args, ctx, async () => ({ allow: false, reason: 'denied' }))).ok).toBe(false);
    expect(await executeDelegateTask(args, { ...ctx, workspace: undefined, workspaceScope: undefined }, allow)).toMatchObject({ code: 'WORKSPACE_REQUIRED' });
    expect(center.list('chat')).toHaveLength(0);
    expect(judge).not.toHaveBeenCalled();
    messages.getMessages.mockResolvedValue([{ ...first, content }]);
    judge.mockResolvedValue(answer('OTHER'));
    await executeDelegateTask(args, ctx, allow);
    expect(judged()).toContain(inJson(content));
    expect(center.list('chat')[0].options?.pptSample).toBeUndefined();
    expect(center.list('chat')[0].prompt).toContain(args.prompt);
  });

// What the preview child wrote for this request (r7 run8), and what the foreground drafted instead after the choice.
const realTitles = ['Q3 业务回顾与 Q4 计划', '营收回顾', '用户增长', '产品进展', '风险与挑战', 'Q4 目标与重点', 'Q4 关键举措', '资源与里程碑'];
const draftedPath = 'output/Q3_业务回顾_minimal.pptx';
const draftedTitles = ['经营总览', '结尾页'];
const draftedCompose = {
  ...args, title: '按 minimal 主题合成 8 页 Q3 业务回顾 PPTX', short_name: '出成片', lane_key: 'q3-ppt', submission_key: 'q3-ppt-deck-minimal',
  prompt: `直接按 minimal 主题合成整套 8 页 PPTX：1. 封面 2. ${draftedTitles[0]}（占位示意数据）3. 营收 4. 用户增长 5. 产品进展 6. 风险与应对 7. Q4 计划 8. ${draftedTitles[1]}。`
    + `输出到工作区 ${draftedPath}，最终回复给出相对路径和 8 页标题清单。`,
};

/** Delegates the preview of `content`, writes the deck the preview child would, answers minimal and delegates the drafted compose. */
async function composeAfterChoice(content: string, root: string) {
  const scoped = createWorkspaceScope('slides', [{ sourceId: 'project', path: root, role: 'primary', access: 'read_write' }]);
  const scopedCtx = { ...ctx, workspace: root, workspaceScope: scoped, workingDir: root };
  const asked = { ...first, content, timestamp: 1 };
  messages.getMessages.mockResolvedValue([asked]);
  const center = getSessionCommandCenter();
  await executeDelegateTask(args, scopedCtx, allow);
  const preview = center.list('chat')[0];
  const directory = preview.options?.pptSample?.directory ?? '';
  mkdirSync(directory);
  writeFileSync(path.join(directory, 'slides.json'), JSON.stringify(realTitles.map((title, i) => ({
    index: i + 1, layout: i ? 'content' : 'cover', title, subtitle: '', footnote: '', bullets: i ? ['评估标准：环比与同比走势', '行动建议：拆分贡献并给出改善项'] : [],
  }))));
  vi.spyOn(center, 'list').mockReturnValue([{ ...preview, status: 'completed' }]);
  const spawn = vi.spyOn(center, 'spawn');
  const history = [asked, ...styleAnswer(directory), { id: 'next', role: 'user', content: '继续', timestamp: 4 }] as Message[];
  messages.getMessages.mockResolvedValue(history);
  judge.mockResolvedValue(answer('COMPOSE'));
  const receipt = await executeDelegateTask({ ...draftedCompose, outputs: [{ format: 'pptx', file: draftedPath }] }, { ...scopedCtx, sourceMessageId: 'next' }, allow);
  const started = await spawn.mock.results[0].value;
  const compose: SessionCommandTask = started.task;
  // The child runs exactly the packaged command the host handed it.
  const command = compose.prompt.split('\n').find(line => line.includes('merge-to-pptx-hybrid.mjs')) ?? '';
  return { receipt, preview, compose, history, file: path.join(directory, path.basename(directory) + '.pptx'), command };
}

function packagedRun(title: string, directory: string, startedAt: number, success: boolean): Message[] {
  const call = (name: string, arguments_: Record<string, unknown>, timestamp: number, ok: boolean): Message[] => [
    { id: name, role: 'assistant', content: '', timestamp, toolCalls: [{ id: name, name, arguments: arguments_ }] },
    { id: `${name}-result`, role: 'tool', content: '', timestamp: timestamp + 1, toolResults: [{ toolCallId: name, success: ok, output: ok ? 'ok' : 'exit code 1' }] },
  ];
  return [
    { id: 'task-title', role: 'user', isMeta: true, content: title, timestamp: startedAt },
    ...call('Write', { file_path: path.join(directory, 'slides.json'), content: '[]' }, startedAt + 1, true),
    ...call('Bash', { command: 'node packaged-step.mjs' }, startedAt + 3, success),
  ];
}

it.each([
  [3, { outputs: [{ format: 'png', file: 'ppt_samples/a.png' }] }],
  [2, { outputs: [{ format: 'image/png', file: 'ppt_samples/a.png' }] }],
  [0, {}],
  [3, {}],
  [3, { outputs: [{ format: 'image/png', file: 'ppt_samples/a.png' }] }],
  [3, { read_only: true, inputs: ['draft.json'], hostOwned: true }],
] as const)('checks the preview contract with %i PNGs, ignoring draft %j', async (count, draft) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'preview-contract-')));
  try {
    const scoped = createWorkspaceScope('slides', [{ sourceId: 'project', path: root, role: 'primary', access: 'read_write' }]);
    messages.getMessages.mockResolvedValue([first]);
    const title = '生成 PPT 样张';
    await executeDelegateTask({ ...args, ...draft, title }, { ...ctx, workspace: root, workspaceScope: scoped, workingDir: root }, allow);
    const preview = getSessionCommandCenter().list('chat')[0];
    const directory = preview.options!.pptSample!.directory;
    const requestedOutputs = preview.options?.requestedOutputs;
    const files = ['corporate', 'minimal', 'bold-editorial'].map(theme => path.join(directory, 'theme-samples', `${theme}.png`));
    expect(requestedOutputs).toEqual({ hostOwned: true, inputs: [], outputs: files.map(file => ({ format: 'png', file })) });
    const startedAt = Date.now() - 1000;
    mkdirSync(path.dirname(files[0]), { recursive: true });
    writeFileSync(path.join(directory, 'slides.json'), '[]');
    files.slice(0, count).forEach(file => writeFileSync(file, 'sample'));
    const run = packagedRun(title, directory, startedAt, true);
    const complete = count === 3;
    const report = files.map(file => `![sample](<${file}>)`).join('\n');
    const gate = await runDeliverableDiskCheckGate({ workingDirectory: root, messages: run, requestedOutputs, finalText: complete ? report : '', repairsUsed: 0 });
    expect(gate.action).toBe(complete ? 'pass' : 'repair');
    const orchestrator = { getMessages: () => run } as AgentOrchestrator;
    const completion = resolveBackgroundRunCompletion(orchestrator, new Set(), root, 'chat', undefined, undefined, preview.id, requestedOutputs, startedAt);
    expect(completion.type).toBe(complete ? 'task_completed' : 'task_error');
    if (complete) {
      const { prompts } = await wakeAfterCompose({ ...preview, status: 'completed', resultText: report }, [{ ...first, role: 'user', timestamp: 1 }]);
      expect(prompts).toHaveLength(1);
      for (const file of files) expect(prompts[0]).toContain(`](<${file}>)`);
      expect(prompts[0]).toContain('These three images are the only outputs of this step and replace any filename checklist later in this message.');
      expect(prompts[0]).toContain('Do not add file links or paths or report the PPTX as missing.');
    } else {
      expect(completion.data.verdict).toBe('deliverable_incomplete');
      const failed = await wakeAfterCompose(
        { ...preview, status: 'failed', resultText: String(completion.data.error) },
        [{ ...first, role: 'user', timestamp: 1 }],
      );
      expect(failed.prompts).toHaveLength(1);
      expect(failed.prompts[0]).not.toMatch(/!\[|AskUserQuestion|choose a style/);
      expect((failed.calls[0][3] as Message['metadata'])?.pptSamples).toBeUndefined();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ['the packaged preview was dispatched', 'PREVIEW', ['q3.pptx', 'theme-samples/a.png', 'q3/theme-samples/b.png'], 'The samples are being made in the background.', []],
  ['the packaged preview was dispatched and the reply names the later deck', 'PREVIEW', ['q3.pptx'], 'I will save q3.pptx once you pick a style.', []],
  ['a report declared next to the preview is missing', 'PREVIEW', ['q3.pptx', 'notes.docx'], 'The samples are being made.', ['notes.docx']],
  ['an ordinary task was delegated instead', 'OTHER', ['q3.pptx', 'theme-samples/a.png'], 'The samples are being made.', ['q3.pptx', 'theme-samples/a.png']],
  ['the user also named a separate deck', 'PREVIEW', ['q3.pptx', 'training.pptx'], 'The samples are being made.', ['training.pptx'], '，另外现在就直接交付 training.pptx'],
  ['the user named the previewed deck', 'PREVIEW', ['slide-deck/q3-review.pptx'], 'The samples are being made.', [], '，成稿保存为 q3.pptx'],
  ['the reply says in Chinese that the later deck is done', 'PREVIEW', ['q3.pptx'], '样张在后台制作，已生成 `q3.pptx`，请查收。', []],
  ['the reply says in English that the later deck is done', 'PREVIEW', ['q3.pptx'], 'The samples are being made in the background. I created `q3.pptx` with 8 slides.', []],
  ['the reply says where the later deck goes, in Chinese', 'PREVIEW', ['q3.pptx'], '样张在后台制作。等你选完风格，成稿保存到 `q3.pptx`。`q3.pptx` 的大纲已生成。', []],
  ['the reply says where the later deck goes, in English', 'PREVIEW', ['q3.pptx'], 'The samples are being made. Once you pick a style, the deck is saved to `q3.pptx`. I created a task for `q3.pptx`.', []],
  ['the reply says the deck is done and names its content, in Chinese', 'PREVIEW', ['q3.pptx'], '已生成包含完整内容的 `q3.pptx`。', []],
  ['the reply says the deck is done and names its content, in English', 'PREVIEW', ['q3.pptx'], 'The samples are being made. I generated `q3.pptx` with the full content.', []],
  ['the reply says the deck was made in the background, in Chinese', 'PREVIEW', ['q3.pptx'], '后台已生成 `q3.pptx`。', []],
  ['the reply says the deck was made in the background, in English', 'PREVIEW', ['q3.pptx'], 'I created `q3.pptx` in the background.', []],
  ['the reply says the deck was made in the chosen style', 'PREVIEW', ['q3.pptx'], '已按你选的风格生成了 `q3.pptx`。', []],
  ['the reply says the deck covers the Q4 plan', 'PREVIEW', ['q3.pptx'], '已生成包含 Q4 计划的 `q3.pptx`。', []],
  ['the reply says the deck is one of several files', 'PREVIEW', ['q3.pptx'], '已生成 `q3.pptx` 等 3 个文件。', []],
  ['the reply says where the deck was saved, with 把', 'PREVIEW', ['q3.pptx'], '已将成稿保存到 `q3.pptx`。', []],
  ['the reply says where the deck goes, without a future word', 'PREVIEW', ['q3.pptx'], '成稿保存到 `q3.pptx`。', []],
  ['the reply says where the deck goes, in English, without a future word', 'PREVIEW', ['q3.pptx'], 'The deck is saved to `q3.pptx`.', []],
  ['the reply says the deck will be generated, in English', 'PREVIEW', ['q3.pptx'], 'The deck `q3.pptx` will be generated after the choice.', []],
  ['the reply says an outline of the deck is done', 'PREVIEW', ['q3.pptx'], '`q3.pptx` 的内容大纲已生成。', []],
  ['the reply says a draft of the deck is done, in English', 'PREVIEW', ['q3.pptx'], 'A draft of `q3.pptx` was created.', []],
  ['the reply says the deck does not exist, in Chinese', 'PREVIEW', ['q3.pptx'], '尚未生成 `q3.pptx`。', []],
  ['the reply says the deck does not exist, in English', 'PREVIEW', ['q3.pptx'], 'No `q3.pptx` was created.', []],
  ['the reply says the deck of the task is done, in Chinese', 'PREVIEW', ['q3.pptx'], '本次任务的成稿 `q3.pptx` 已生成。', []],
  ['the reply says the deck is done, with a remark in brackets', 'PREVIEW', ['q3.pptx'], '已生成 `q3.pptx`（本次任务的成稿）。', []],
  ['the reply says the deck was made in the chosen scheme', 'PREVIEW', ['q3.pptx'], '已按你选的方案生成了 `q3.pptx`。', []],
  ['the reply says the deck of the task was created, in English', 'PREVIEW', ['q3.pptx'], 'The deck `q3.pptx` for this task was created.', []],
  ['the reply says a task to make the deck was created, in Chinese', 'PREVIEW', ['q3.pptx'], '已创建后台任务来生成 `q3.pptx`。', []],
  ['the reply says a task to make the deck was created, in English', 'PREVIEW', ['q3.pptx'], 'I created a task to generate `q3.pptx`.', []],
  ['the reply says the outline of the deck was created, in English', 'PREVIEW', ['q3.pptx'], "I created `q3.pptx`'s outline.", []],
  ['the reply says samples were made for the deck, in Chinese', 'PREVIEW', ['q3.pptx'], '已为 `q3.pptx` 生成了三张样张。', []],
  ['the reply says samples were made for the deck, in English', 'PREVIEW', ['q3.pptx'], 'I generated the samples for `q3.pptx`.', []],
  ['the reply says the deck for the board meeting is done', 'PREVIEW', ['q3.pptx'], '已生成董事会汇报 `q3.pptx`。', []],
  ['the reply says the deck for the quarterly meeting is done', 'PREVIEW', ['q3.pptx'], '已生成季度会议用的 `q3.pptx`，请查收。', []],
  ['the reply says the deck was created with no errors', 'PREVIEW', ['q3.pptx'], 'I created `q3.pptx` with no errors.', []],
  ['the reply says the deck was generated before the meeting', 'PREVIEW', ['q3.pptx'], 'I generated `q3.pptx` before your meeting.', []],
  ['the reply says in other words that the deck is done', 'PREVIEW', ['q3.pptx'], '`q3.pptx` 做好了，请查收。', []],
  ['the reply says the deck was made in the background, with a word in between', 'PREVIEW', ['q3.pptx'], '已在后台生成q3.pptx。', []],
  ['the reply links the deck', 'PREVIEW', ['slide-deck/q3.pptx'], 'Done: [q3.pptx](!open:slide-deck/q3.pptx)', []],
  ['the reply names a sample file', 'PREVIEW', ['theme-samples/a.png'], '样张 theme-samples/a.png 已生成。', []],
  ['an ordinary task was delegated and the reply says the deck is done', 'OTHER', ['q3.pptx'], '已生成 `q3.pptx`。', ['q3.pptx']],
  ['the plan names one of two declared decks', 'PREVIEW', ['q3.pptx', 'training.pptx'], 'The samples are being made.', ['training.pptx'], '', '。成稿 q3.pptx 等用户选完再做'],
  ['a separate deck is owed and the same preview was delegated twice', 'PREVIEW', ['q3.pptx', 'training.pptx'], 'The samples are being made.', ['training.pptx'], '，另外现在就直接交付 training.pptx', '', 'again'],
] as const)('holds the foreground turn to its declared files when %s', async (_when, step, declared, finalText, missing, alsoAsked: string = '', alsoPlanned: string = '', again: string = '') => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'declared-deck-')));
  try {
    const scoped = createWorkspaceScope('slides', [{ sourceId: 'project', path: root, role: 'primary', access: 'read_write' }]);
    const asked: Message = { id: 'first', role: 'user', content: request + delegate + alsoAsked, timestamp: Date.now() - 1000 };
    const plan = { ...args, prompt: args.prompt + alsoPlanned };
    messages.getMessages.mockResolvedValue([asked]);
    judge.mockResolvedValue(answer(step));
    const artifact = ArtifactState.forTest();
    const declare = { id: 'declare', name: 'declare_deliverables', arguments: { final_artifacts: [...declared] } };
    recordDeclareDeliverables({ workingDirectory: root, sessionId: 'chat', turnTrace: { record: vi.fn() }, artifact } as unknown as RuntimeContext, [declare]);
    const receipt = await executeDelegateTask(plan, { ...ctx, workspace: root, workspaceScope: scoped, workingDir: root }, allow);
    expect(receipt.ok).toBe(true);
    const delegated = [{ id: 'delegate', plan, receipt }];
    if (again) {
      // No worker runs in this test, so keep the first task open for the second call to reuse.
      const center = getSessionCommandCenter();
      const created = center.list.bind(center);
      vi.spyOn(center, 'list').mockImplementation(sessionId => created(sessionId).map(task => ({ ...task, status: 'running' })));
      const second = { ...plan, submission_key: again };
      delegated.push({ id: again, plan: second, receipt: await executeDelegateTask(second, { ...ctx, workspace: root, workspaceScope: scoped, workingDir: root }, allow) });
      expect(center.list('chat')).toHaveLength(1);
    }
    writeFileSync(path.join(root, 'slides.json'), '[]');
    const turn: Message[] = [
      asked,
      { id: 'draft', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [{ id: 'write', name: 'Write', arguments: { file_path: path.join(root, 'slides.json'), content: '[]' } }] },
      { id: 'drafted', role: 'tool', content: '', timestamp: Date.now(), toolResults: [{ toolCallId: 'write', success: true, output: 'ok' }] },
      { id: 'plan', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [declare, ...delegated.map(call => ({ id: call.id, name: 'delegate_task', arguments: call.plan }))] },
      { id: 'receipt', role: 'tool', content: '', timestamp: Date.now(), toolResults: [
        { toolCallId: 'declare', success: true, output: 'ok' },
        ...delegated.map(({ id, receipt: result }) => ({ toolCallId: id, success: result.ok, output: result.ok ? String(result.output) : '', metadata: result.meta })),
      ] },
    ];
    const gate = (repairsUsed: number) => runDeliverableDiskCheckGate({
      workingDirectory: root, messages: turn, declaredDeliverables: artifact.declaredDeliverables, finalText, repairsUsed, artifact,
    });
    const [firstPass, settled] = [await gate(0), await gate(1)];
    expect(firstPass.action).toBe(missing.length ? 'repair' : 'pass');
    expect(firstPass.missing.map(item => item.claim.claimed)).toEqual(missing);
    // After the one repair round the turn is reported as failed. Otherwise its reply goes out, and when it names the
    // later deck or a sample the host adds what this turn really did, however the reply words it. The one deck the
    // user named is reported by name when the plan does not mention it.
    const note = (/q3\.pptx|a\.png/.test(finalText) ? `\n\n${PPT_PREVIEW_ONLY_NOTE.zh}` : '')
      + (alsoAsked.includes('成稿保存为') ? `\n\n${PPT_NAMED_DECK_NOT_MADE.zh('`q3.pptx`')}` : '');
    if (missing.length) for (const file of missing) expect('content' in settled ? settled.content : '').toContain(path.basename(file));
    else expect(settled).toMatchObject({ action: 'pass', content: finalText + note });
    if (missing.length) expect('content' in settled ? settled.content : '').not.toContain(PPT_PREVIEW_ONLY_NOTE.zh);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ['zh', '成稿 `q3.pptx` 选完风格再做。', undefined, true],
  ['en', 'I created `q3.pptx` with 8 slides.', undefined, true],
  ['en', 'I started from your `q3.pptx`.', 'q3.pptx', false],
  ['zh', '参考了你给的q3.pptx。', 'q3.pptx', false],
  ['zh', '样张在后台制作，做好后发给你，选定后出完整 8 页 PPTX。', undefined, false],
] as const)('adds the host note in the %s UI only when the reply names a file that is not there: %s', async (locale, finalText, onDisk, noted) => {
  ui.locale = locale;
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'preview-note-')));
  try {
    if (onDisk) writeFileSync(path.join(root, onDisk), 'deck');
    const turn: Message[] = [
      { id: 'first', role: 'user', content: request + delegate, timestamp: 1 },
      { id: 'plan', role: 'assistant', content: '', timestamp: 2, toolCalls: [{ id: 'delegate', name: 'delegate_task', arguments: args }] },
      { id: 'receipt', role: 'tool', content: '', timestamp: 3, toolResults: [{ toolCallId: 'delegate', success: true, output: 'ok', metadata: { pptSampleStage: 'preview', pptSampleTaskId: 'task' } }] },
    ];
    const gate = await runDeliverableDiskCheckGate({ workingDirectory: root, messages: turn, finalText, repairsUsed: 0 });
    expect(gate).toMatchObject({ action: 'pass', missing: [], content: noted ? `${finalText}\n\n${PPT_PREVIEW_ONLY_NOTE[locale]}` : finalText });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ['zh', '，另外现在就直接交付 training.pptx', '', '样张在后台制作。', undefined, '\n\n`training.pptx` 现在还没有生成。如果它是另外一份现在就要的 PPT，请告诉我，会单独制作。'],
  ['en', '，另外现在就直接交付 training.pptx', '', 'The samples are being made.', undefined, '\n\n`training.pptx` has not been made yet. If it is a separate deck you want now, tell me and it will be made on its own.'],
  ['zh', '，另外现在就直接交付 training.pptx', '', '`training.pptx` 已生成。', undefined, `\n\n${PPT_PREVIEW_ONLY_NOTE.zh}\n\n\`training.pptx\` 现在还没有生成。如果它是另外一份现在就要的 PPT，请告诉我，会单独制作。`],
  ['zh', '，成稿保存为 training.pptx', '。成稿 training.pptx 等用户选完再做', '样张在后台制作。', undefined, ''],
  ['zh', '，另外现在就直接交付 training.pptx', '', '样张在后台制作，另一份已写好。', 'out/training.pptx', ''],
  // Another task has it: that task reports it, so nothing is said about it here. The deck of the samples still is not there.
  ['en', '，另外现在就直接交付 training.pptx', '', 'Both jobs are running, the samples and `training.pptx`.', undefined, '', 1],
  ['en', '，另外现在就直接交付 training.pptx', '', 'Both are running. `q3.pptx` follows `training.pptx`.', undefined, `\n\n${PPT_PREVIEW_ONLY_NOTE.en}`, 1],
  ['en', '，另外现在就直接交付 training.pptx，成稿保存为 q3.pptx', '。成稿 q3.pptx 等用户选完再做', 'Both are running.', undefined, '', 1],
  ['zh', '，另外现在就直接交付 training.pptx', '', '样张在后台制作。', undefined, `\n\n${PPT_NAMED_DECK_NOT_MADE.zh('`training.pptx`')}`, 0],
] as const)('in the %s UI names the one deck the user asked for (%s) unless the preview plan has it (%s): %s', async (locale, asked, planned, finalText, onDisk, note, otherTasks: number | undefined = undefined) => {
  ui.locale = locale;
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'preview-named-')));
  try {
    const declared = onDisk ?? 'training.pptx';
    if (onDisk) { mkdirSync(path.join(root, 'out')); writeFileSync(path.join(root, onDisk), 'deck'); }
    const artifact = ArtifactState.forTest();
    const declare = { id: 'declare', name: 'declare_deliverables', arguments: { final_artifacts: [declared] } };
    recordDeclareDeliverables({ workingDirectory: root, sessionId: 'chat', turnTrace: { record: vi.fn() }, artifact } as unknown as RuntimeContext, [declare]);
    const turn: Message[] = [
      { id: 'first', role: 'user', content: request + delegate + asked, timestamp: 1 },
      { id: 'plan', role: 'assistant', content: '', timestamp: 2, toolCalls: [declare, { id: 'delegate', name: 'delegate_task', arguments: { ...args, prompt: args.prompt + planned } },
        ...(otherTasks === undefined ? [] : [{ id: 'other', name: 'delegate_task', arguments: { ...args, prompt: '做 2 页培训 PPT，保存为 training.pptx' } }])] },
      { id: 'receipt', role: 'tool', content: '', timestamp: 3, toolResults: [{ toolCallId: 'delegate', success: true, output: 'ok', metadata: { pptSampleStage: 'preview', pptSampleTaskId: 'task' } },
        ...(otherTasks === undefined ? [] : [{ toolCallId: 'other', success: true, output: 'ok', metadata: otherTasks ? { sessionTask: { outcome: 'accepted', tasks: [{ status: 'running' }] } } : {} }])] },
    ];
    const gate = await runDeliverableDiskCheckGate({ workingDirectory: root, messages: turn, declaredDeliverables: artifact.declaredDeliverables, finalText, repairsUsed: 0 });
    // The host cannot tell this deck from the one the samples are for, so the turn does not fail, but the user is told.
    expect(gate).toMatchObject({ action: 'pass', missing: [], content: finalText + note });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ['the later deck', 'does not hold', 1, ['q3.pptx'], [], ''],
  ['a separate deck, when the preview was delegated before and two more calls were handed off', 'holds', 2, ['q3.pptx', 'training.pptx'], ['training.pptx'], '，另外现在就直接交付 training.pptx'],
] as const)('for %s, %s a turn the host handed off itself', async (_deck, _holds, calls, declared, missing, alsoAsked) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'handed-off-preview-')));
  try {
    const scoped = createWorkspaceScope('slides', [{ sourceId: 'project', path: root, role: 'primary', access: 'read_write' }]);
    const asked: Message = { id: 'first', role: 'user', content: request + delegate + alsoAsked, timestamp: Date.now() - 1000 };
    messages.getMessages.mockResolvedValue([asked]);
    const turn = new TurnState();
    turn.beginRun(asked.content);
    const runtime = {
      sessionId: 'chat', runId: 'run', workingDirectory: root, workspaceScope: scoped, messages: [asked], foregroundToolFace: true,
      allowedToolNames: ['Read', 'delegate_task'], artifact: ArtifactState.forTest(), turn, turnQualityState: {},
      control: ControlState.forTest({} as never), turnTrace: { record: vi.fn() }, onEvent: vi.fn(), toolExecutor: {}, maxToolCallRetries: 2,
      modelConfig: { provider: 'test', model: 'chat' }, stats: RunStatsState.forTest({} as never), contextHealth: ContextHealthState.forTest({} as never),
    } as unknown as RuntimeContext;
    const declare = { id: 'declare', name: 'declare_deliverables', arguments: { final_artifacts: [...declared] } };
    recordDeclareDeliverables(runtime, [declare]);
    runtime.messages.push({ id: 'declared', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [declare] });
    const denied = Array.from({ length: calls }, (_, i) => ({ id: `bash-${i}`, name: 'Bash', arguments: { command: 'node theme-samples.mjs slides' } }));
    // No worker runs in this test, so keep the created task in its running state.
    const center = getSessionCommandCenter();
    const created = center.list.bind(center);
    vi.spyOn(center, 'list').mockImplementation(sessionId => created(sessionId).map(task => ({ ...task, status: 'running' })));
    if (calls > 1) {
      const receipt = await executeDelegateTask(args, { ...ctx, workspace: root, workspaceScope: scoped, workingDir: root }, allow);
      runtime.messages.push(
        { id: 'delegated', role: 'assistant', content: '', timestamp: Date.now(), toolCalls: [{ id: 'delegate', name: 'delegate_task', arguments: args }] },
        { id: 'receipt', role: 'tool', content: '', timestamp: Date.now(), toolResults: [{ toolCallId: 'delegate', success: receipt.ok, output: 'ok', metadata: receipt.ok ? receipt.meta : {} }] },
      );
    }
    let id = 0;
    const settled = await settleForegroundToolDenial({
      ctx: runtime, guard: { toolCallRetryCount: 0 }, response: { type: 'tool_use', toolCalls: denied }, toolCalls: denied, planModeActive: () => false,
      contextAssembly: {
        generateId: () => `sealed-${id += 1}`, injectSystemMessage: vi.fn(),
        addAndPersistMessage: async (message: Message) => { runtime.messages.push(message); },
      },
    } as unknown as Parameters<typeof settleForegroundToolDenial>[0]);
    expect(settled).toBe('break');
    expect(center.list('chat')[0].options?.pptSample?.stage).toBe('preview');
    const gate = await runDeliverableDiskCheckGate({
      workingDirectory: root, messages: runtime.messages, declaredDeliverables: runtime.artifact.declaredDeliverables,
      finalText: runtime.messages.at(-1)?.content ?? '', repairsUsed: 0,
    });
    expect(runtime.messages.flatMap(message => message.toolResults ?? []).filter(result => result.metadata?.pptSampleStage === 'preview')).toHaveLength(calls > 1 ? calls + 1 : 1);
    expect(gate.missing.map(item => item.claim.claimed)).toEqual(missing);
    expect(gate.action).toBe(missing.length ? 'repair' : 'pass');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each<[string, string, boolean, 'break' | 'continue', RegExp | undefined]>([
  ['the style is chosen, English UI', 'en', true, 'break', /^The deck will use the minimal style \(white background with a dark accent\)\. [^\n]+\n\n\[Build the full slide deck in the minimal style\]\(!send\)$/],
  ['the style is chosen, Chinese UI', 'zh', true, 'break', /^已选定 minimal 风格（白底配深色强调），[^\n]+\n\n\[用 minimal 合成整套 PPT\]\(!send\)$/],
  ['no style is chosen yet', 'en', false, 'continue', undefined],
])('ends a PPT report whose model starts building the deck itself when %s', async (_when, locale, chosen, action, reply) => {
  ui.locale = locale;
  const wake: Message = {
    id: 'wake', role: 'user', isMeta: true, content: 'done', timestamp: 1,
    metadata: { relayedInput: { source: 'background-wake', taskId: 'preview' }, pptSamples: ['/w/theme-samples/minimal.png'] },
  };
  const turn = new TurnState();
  turn.beginRun(request);
  const runtime = {
    sessionId: 'chat', runId: 'run', workingDirectory: '/w', messages: [wake, ...(chosen ? styleAnswer() : [])], foregroundToolFace: true,
    allowedToolNames: ['Read', 'AskUserQuestion'], artifact: ArtifactState.forTest(), turn, turnQualityState: {}, persistMessage: vi.fn(),
    control: ControlState.forTest({} as never), turnTrace: { record: vi.fn() }, onEvent: vi.fn(), toolExecutor: {}, maxToolCallRetries: 2,
    modelConfig: { provider: 'test', model: 'chat' }, stats: RunStatsState.forTest({} as never), contextHealth: ContextHealthState.forTest({} as never),
  } as unknown as RuntimeContext;
  const write = { id: 'write', name: 'Write', arguments: { file_path: '/w/build_deck.py', content: 'x' } };
  let id = 0;
  const guard = { toolCallRetryCount: 0 };
  const settled = await settleForegroundToolDenial({
    ctx: runtime, guard, response: { type: 'tool_use', content: '\n\n', toolCalls: [write] }, toolCalls: [write], planModeActive: () => false,
    contextAssembly: {
      generateId: () => `row-${id += 1}`, injectSystemMessage: vi.fn(),
      addAndPersistMessage: (message: Message) => addAndPersistMessage({ runtime, recordContextEventsForMessage: vi.fn() } as never, message),
    },
  } as unknown as Parameters<typeof settleForegroundToolDenial>[0]);
  expect(settled).toBe(action);
  // The refused step stays on record either way.
  expect(runtime.messages.flatMap(message => message.toolResults ?? []).at(-1)).toMatchObject({ toolCallId: 'write', success: false });
  const last = runtime.messages.at(-1);
  if (reply) expect(last?.content).toMatch(reply);
  else expect(last?.role).toBe('tool');
  expect(runtime.messages.filter(message => message.content.includes('](!send)'))).toHaveLength(reply ? 1 : 0);
  expect(getTaskDeliveryFailure(runtime.messages, 0)).toBe(chosen ? undefined : 'write_failed');
});

it.each([['zh', chatInputZh], ['en', chatInputEn]] as const)('sends a compose click that reads as a deck to delegate in the %s UI', async (locale, copy) => {
  ui.locale = locale;
  messages.getMessages.mockResolvedValue([first]);
  await executeDelegateTask(args, ctx, allow);
  const preview = getSessionCommandCenter().list('chat')[0];
  const report = preview.options?.requestedOutputs?.outputs.map(({ file }) => `![sample](<${file}>)`).join('\n');
  const { prompts } = await wakeAfterCompose({ ...preview, status: 'completed', resultText: report }, [{ ...first, role: 'user', timestamp: 1 }]);
  const label = /end it with \[([^\]]+)\]\(!send\)/.exec(prompts[0])?.[1].replace('<theme>', 'minimal') ?? '';
  expect(/[\u4e00-\u9fff]/.test(label)).toBe(locale === 'zh');
  const rules = getSessionCommandCenterTurnRulesForPrompt(copy.chatInput.iactChipConfirmation.replace('{label}', label));
  expect(rules.join('\n')).toContain('delegate the full end-to-end production');
});

it('keeps ordinary drafted outputs but ignores the model ownership flag', async () => {
  messages.getMessages.mockResolvedValue([{ ...first, content: 'Write a report' }]);
  const outputs = [{ format: 'pdf', file: 'report.pdf' }];
  await executeDelegateTask({ ...args, title: 'Write a report', prompt: 'Write report.pdf', outputs, hostOwned: true }, ctx, allow);
  expect(getSessionCommandCenter().list('chat')[0].options?.requestedOutputs).toEqual({ outputs, inputs: [] });
});

it.each(['non-zero', 'no file', 'empty', 'stale', 'fresh'])('checks compose completion: %s', async state => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'compose-contract-')));
  try {
    const { compose, file } = await composeAfterChoice(request, root);
    const requestedOutputs = compose.options?.requestedOutputs;
    expect(requestedOutputs).toEqual({ hostOwned: true, inputs: [], outputs: [{ format: 'pptx', file }] });
    const startedAt = Date.now() - 1000;
    if (state === 'fresh' || state === 'stale' || state === 'empty') writeFileSync(file, state === 'empty' ? '' : 'deck');
    if (state === 'stale') utimesSync(file, new Date(startedAt - 1000), new Date(startedAt - 1000));
    const run = packagedRun(draftedCompose.title, path.dirname(file), startedAt, state !== 'non-zero');
    const completion = resolveBackgroundRunCompletion({ getMessages: () => run } as AgentOrchestrator, new Set(), root, 'chat', undefined, undefined, compose.id, requestedOutputs, startedAt);
    expect(completion.type).toBe(state === 'fresh' ? 'task_completed' : 'task_error');
    if (['no file', 'empty', 'stale'].includes(state)) expect(completion.data.verdict).toBe('deliverable_incomplete');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ['compose', 'written', true], ['compose', 'missing', false], ['preview', 'written', true], ['preview', 'missing', false], ['ordinary', 'written', false],
] as const)('holds the packaged %s step to the host files (%s) when the model declares the deck under the user\'s own name', async (stage, state, complete) => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'declared-in-step-')));
  try {
    const { preview, compose } = await composeAfterChoice(request, root);
    const task = stage === 'preview' ? preview : compose;
    const contract = task.options!.requestedOutputs!;
    const files = contract.outputs.map(({ file }) => file!);
    const startedAt = Date.now() - 1000;
    mkdirSync(path.dirname(files[0]), { recursive: true });
    // One file short: the step's own file is what is missing then, not only the declared one.
    files.slice(state === 'missing' ? 1 : 0).forEach(file => writeFileSync(file, 'made by the packaged command'));
    const requestedOutputs = stage === 'ordinary' ? { outputs: contract.outputs, inputs: [] } : contract;
    const finalText = stage === 'preview' ? files.map(file => `![sample](<${file}>)`).join('\n') : `[PPTX](<${files[0]}>)`;
    const run = [...packagedRun(task.title, path.dirname(files[0]), startedAt, true), { id: 'end', role: 'assistant' as const, content: finalText, timestamp: startedAt + 9 }];
    const declaredDeliverables = { finalArtifacts: [path.join(root, 'q3-review.pptx')], declaredAtMs: startedAt + 2 } as ArtifactState['declaredDeliverables'];
    const gate = await runDeliverableDiskCheckGate({ workingDirectory: root, messages: run, declaredDeliverables, requestedOutputs, finalText, repairsUsed: 0 });
    expect(gate.action).toBe(complete ? 'pass' : 'repair');
    expect(gate.missing.map(item => item.claim.resolved)).toEqual(complete ? [] : [stage === 'ordinary' ? path.join(root, 'q3-review.pptx') : files[0]]);
    if (stage === 'ordinary') return;
    const completion = resolveBackgroundRunCompletion({ getMessages: () => run } as AgentOrchestrator, new Set(), root, 'chat', undefined, undefined, task.id, contract, startedAt);
    expect(completion.type).toBe(complete ? 'task_completed' : 'task_error');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function runMerge(command: string) {
  const env = { ...process.env };
  delete env.NODE_PATH;
  return spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', env });
}

/** The production wake for a completed compose task; returns what reached the foreground: host reply or model prompt. */
async function wakeAfterCompose(task: SessionCommandTask, history: Message[]) {
  const deliverForegroundReply = vi.fn(async (_sessionId: string, _message: Message) => undefined);
  const sendMessage = vi.fn(async (..._args: unknown[]) => undefined);
  const orchestrator = { isProcessing: () => false, sendMessage };
  const manager = {
    getSessionState: () => ({ status: 'idle' }), getWaitingQueue: () => [], hasActivePrimaryRun: () => false,
    getOrCreateCurrentOrchestrator: () => orchestrator, setSessionContext: vi.fn(), setWorkingDirectory: vi.fn(),
    deliverForegroundReply, on: vi.fn(), onRunIdle: vi.fn(), emitAgentEventForSession: vi.fn(), observeAgentEvents: () => () => undefined,
  };
  const dependencies = {
    getTaskManager: () => manager,
    loadSession: async () => ({ id: 'chat', title: '会话', type: 'chat', messages: history, createdAt: 1, updatedAt: 1, todos: [], messageCount: history.length }),
    hasQueuedUserInput: () => false, isVoiceSession: () => false, recordWakeFailureNote: vi.fn(async () => undefined),
    recordWakeDeferredNote: vi.fn(async () => undefined), setTimeout: vi.fn(() => 1), clearTimeout: vi.fn(), logger: { info: vi.fn(), warn: vi.fn() },
  } as unknown as ForegroundWakeDependencies;
  await createForegroundWake(dependencies)(task, task.status === 'failed' ? 'failed' : 'completed');
  return {
    replies: deliverForegroundReply.mock.calls.map(([, message]) => message.content),
    prompts: sendMessage.mock.calls.map(([prompt]) => String(prompt)),
    calls: sendMessage.mock.calls,
  };
}

it.each([request, request + delegate])('reports only the delivered deck after composing the chosen style: %s', async content => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ppt-compose-report-')));
  try {
    const { receipt, compose, history, file, command } = await composeAfterChoice(content, root);
    expect(compose.options?.pptSample?.stage).toBe('compose');
    // While composing, the foreground hears the chosen style and the real slide count, and nothing it drafted.
    const progress = JSON.stringify(receipt);
    for (const drafted of [draftedPath, ...draftedTitles]) expect(progress).not.toContain(drafted);
    expect(receipt.meta?.modelGuidance).toContain('say only that the minimal style is being composed into the full 8-slide deck');
    expect(receipt.meta?.modelGuidance).toContain('do not apply: name none of them');
    expect(command).toContain(`--text-only --theme minimal --output '${file}'`);
    const merged = runMerge(command);
    expect(merged.status, merged.stderr).toBe(0);
    expect(merged.stdout).toContain(`Created (text-only): ${file}`);
    // On completion the host reads the delivered deck and reports it itself: no model turn to repeat the draft.
    const { replies, prompts } = await wakeAfterCompose({ ...compose, status: 'completed', resultText: `[PPTX](<${file}>)` }, history);
    expect(prompts).toEqual([]);
    expect(replies).toHaveLength(1);
    const [reply] = replies;
    expect(reply).toContain(`[PPTX](<${file}>)`);
    expect(reply).toContain('minimal');
    expect(reply).toContain('8 页');
    for (const [i, title] of realTitles.entries()) expect(reply).toContain(`${i + 1}. ${title}`);
    for (const drafted of [draftedPath, ...draftedTitles, '占位', 'slides.json', 'Created']) expect(reply).not.toContain(drafted);
    // The same facts in the user's language.
    const english = history.map(m => m.role === 'user' ? { ...m, content: 'Make an 8-slide quarterly deck, show three styles first. Continue.' } : m);
    const [en] = (await wakeAfterCompose({ ...compose, status: 'completed', resultText: `[PPTX](<${file}>)` }, english)).replies;
    expect(en).toContain('The 8-slide deck is ready in the minimal style. Slides in order:');
    expect(en).toContain(`2. ${realTitles[1]}`);
    expect(en).toContain(`[PPTX](<${file}>)`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('does not report a composed deck this task did not write', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'ppt-compose-missing-')));
  try {
    const { compose, history, file, command } = await composeAfterChoice(request, root);
    const done = { ...compose, status: 'completed' as const, resultText: `[PPTX](<${file}>)` };
    const missing = await wakeAfterCompose(done, history);
    expect(runMerge(command).status).toBe(0);
    // A deck already there before this task started is an earlier one, not this delivery.
    utimesSync(file, new Date(compose.createdAt - 60_000), new Date(compose.createdAt - 60_000));
    const stale = await wakeAfterCompose(done, history);
    for (const { replies, prompts } of [missing, stale]) {
      expect(replies).toEqual([]);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain(`The host found no deck written by this task at <${file}>`);
      expect(prompts[0]).toContain('the minimal deck was not delivered this time');
      expect(prompts[0]).not.toContain('deliver the completed');
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('keeps packaged preview wakes free of checklists, file-link footers and PPTX repairs while ordinary wakes keep checklists', async () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'preview-wake-clean-')));
  try {
    const scoped = createWorkspaceScope('slides', [{ sourceId: 'project', path: root, role: 'primary', access: 'read_write' }]);
    const scopedCtx = { ...ctx, workspace: root, workspaceScope: scoped, workingDir: root };
    const asked = { ...first, role: 'user' as const, content: request, timestamp: 1 };
    messages.getMessages.mockResolvedValue([asked]);
    await executeDelegateTask(args, scopedCtx, allow);
    const preview = getSessionCommandCenter().list('chat')[0];
    const directory = preview.options!.pptSample!.directory;
    const files = ['corporate', 'minimal', 'bold-editorial'].map(theme => path.join(directory, 'theme-samples', `${theme}.png`));
    mkdirSync(path.dirname(files[0]), { recursive: true });
    files.forEach(file => writeFileSync(file, 'sample'));
    const report = files.map(file => `![sample](<${file}>)`).join('\n');

    const previewWake = await wakeAfterCompose({ ...preview, status: 'completed', resultText: report }, [asked]);
    expect(previewWake.calls).toHaveLength(1);
    const [previewPrompt, , previewOptions, previewMeta] = previewWake.calls[0] as [string, unknown, { requestedOutputs?: RuntimeContext['requestedOutputs'] }, Message['metadata']];
    expect(previewPrompt).not.toContain('Check these filenames');
    expect(previewMeta?.relayedInput?.source).toBe('background-wake');
    expect(previewMeta?.pptSamples).toEqual(files);

    const wakeMessages: Message[] = [
      asked,
      { id: 'wake', role: 'user', isMeta: true, content: previewPrompt, timestamp: 2, metadata: previewMeta },
      ...styleAnswer(directory).map((msg, i) => ({ ...msg, timestamp: 3 + i })),
    ];
    const replyText = '已选定 minimal 风格。[用 minimal 合成整套 PPT](!send)';
    const gate = await runDeliverableDiskCheckGate({
      workingDirectory: root,
      messages: wakeMessages,
      requestedOutputs: previewOptions?.requestedOutputs,
      finalText: replyText,
      repairsUsed: 0,
    });
    expect(gate.action).toBe('pass');
    const assistantMessage: Message = { id: 'choice-reply', role: 'assistant', timestamp: 10, content: replyText, contentParts: [{ type: 'text', text: replyText }] };
    await reconcileFinalOutputs({
      workingDirectory: root,
      messages: wakeMessages,
      requestedOutputs: previewOptions?.requestedOutputs,
    } as RuntimeContext, assistantMessage);
    expect(assistantMessage.content).toBe(replyText);

    const incompleteWake = await wakeAfterCompose({ ...preview, status: 'completed', resultText: 'no images' }, [asked]);
    expect((incompleteWake.calls[0][3] as Message['metadata'])?.pptSamples).toBeUndefined();

    // Ordinary delegation keeps its filename checklist and contract.
    const ordinaryOutputs = [{ format: 'pdf', file: 'report.pdf' }, { format: 'md', file: 'summary.md' }];
    const ordinaryRequest = 'Write report.pdf and summary.md';
    messages.getMessages.mockResolvedValue([{ ...first, content: ordinaryRequest }]);
    await executeDelegateTask({ ...args, title: ordinaryRequest, prompt: ordinaryRequest, outputs: ordinaryOutputs }, scopedCtx, allow);
    const ordinary = getSessionCommandCenter().list('chat')[1];
    const ordinaryWake = await wakeAfterCompose({ ...ordinary, status: 'completed', resultText: 'done' }, [{ ...first, role: 'user' as const, content: ordinaryRequest, timestamp: 1 }]);
    const [ordinaryPrompt, , ordinaryOptions, ordinaryMeta] = ordinaryWake.calls[0] as [string, unknown, { requestedOutputs?: RuntimeContext['requestedOutputs'] }, Message['metadata']];
    expect(ordinaryPrompt).toContain('Check these filenames from the request: report.pdf, summary.md.');
    expect(ordinaryOptions?.requestedOutputs).toEqual({ outputs: ordinaryOutputs, inputs: [] });
    expect(ordinaryMeta?.pptSamples).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
