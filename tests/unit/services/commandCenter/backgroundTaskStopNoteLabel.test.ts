import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// N-FIX-BGTASK-CARD-DONE-WITH-FAILED-CONTENT-REST5：
// 卡片下停止行「」里的名字从 2-4 字符引用键（「抓gui」/「抓取do」这类半截词）换成完整任务标题；
// 超长标题在词边界截断（绝不在英文单词内部下刀），中文界面遇到纯英文标题退回短键。
// 全部走产线入口 projectTerminalResult（两个调用点：stopped 与 cancelled）和
// recordBackgroundTaskStopNote（backgroundSubagentRegistry 与投影共用的落库函数），
// 只替换写路径（sessionManager 捕获）、locale（configService）与 TaskManager 收口外的重壳。

const harness = vi.hoisted(() => ({
  locale: 'zh' as 'zh' | 'en',
  messages: [] as Array<{ sessionId: string; id: string; role: string; content: string; metadata: unknown }>,
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({
    addMessageToSession: async (sessionId: string, message: { id: string; role: string; content: string; metadata?: unknown }) => {
      harness.messages.push({ sessionId, id: message.id, role: message.role, content: message.content, metadata: message.metadata });
    },
  }),
}));

vi.mock('../../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: harness.locale } }) }),
}));

vi.mock('../../../../src/host/services/auth/authService', () => ({
  getAuthService: () => ({ getCurrentUser: () => ({ id: 'u1' }), addAuthChangeCallback: () => () => undefined }),
}));

vi.mock('../../../../src/host/services/infra/supabaseService', () => ({
  getSupabase: () => null,
  isSupabaseInitialized: () => false,
}));

vi.mock('../../../../src/host/agent/agentOrchestrator', () => ({
  AgentOrchestrator: class {},
}));

vi.mock('../../../../src/host/platform', () => ({
  app: { getPath: () => '/tmp' },
  AppWindow: { getAllWindows: () => [] },
  broadcastToRenderer: vi.fn(),
  hasInteractiveUi: () => false,
}));

vi.mock('../../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ isReady: true, updateSession: vi.fn() }),
}));

vi.mock('../../../../src/host/task/TaskManager', () => ({
  getTaskManager: () => ({ emitAgentEventForSession: () => undefined }),
}));

import { recordBackgroundTaskStopNote } from '../../../../src/host/services/commandCenter/backgroundTaskStopNote';
import { projectTerminalResult } from '../../../../src/host/services/commandCenter/terminalResultProjection';
import type { SessionCommandTask } from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resolveBackgroundRunTerminal } from '../../../../src/host/task/backgroundRunOutcome';
import type { Message } from '../../../../src/shared/contract';
import { HostReasonCode } from '../../../../src/shared/contract/permission';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';

function makeTask(overrides: Partial<SessionCommandTask> = {}): SessionCommandTask {
  return {
    id: 'task-1',
    sessionId: 'session-label',
    title: '周报',
    shortName: '周报',
    laneKey: 'lane-a',
    submissionKey: 'sub-a',
    prompt: 'do it',
    workspaceScope: createWorkspaceScope('p', [{ sourceId: 's', path: '/tmp', role: 'primary', access: 'read_write' }]),
    status: 'cancelled',
    attempt: 1,
    createdAt: 1,
    updatedAt: 1,
    summary: '结果说明',
    ...overrides,
  };
}

function stopNoteRows(): Array<{ id: string; content: string; metadata: unknown }> {
  return harness.messages.filter((row) => row.id.startsWith('background-task-stopped-'));
}

describe('停止行标题：完整任务名，词边界截断，中文界面不印整句英文', () => {
  beforeEach(() => {
    harness.locale = 'zh';
    harness.messages.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('中英混排标题（cancelled 投影）：显示完整标题，不再用半截短键；[任务结果] 行仍用短键', async () => {
    await projectTerminalResult(makeTask({ title: '抓取 GUI 文档', shortName: '抓gui' }), 'cancelled');

    const notes = stopNoteRows();
    expect(notes).toHaveLength(1);
    expect(notes[0].id).toBe('background-task-stopped-task-1');
    expect(notes[0].content).toBe('「抓取 GUI 文档」：这个后台任务已取消。');
    // [任务结果] 行不在本单范围：引用键原样保留。
    const resultRow = harness.messages.find((row) => row.id === 'session-task-result-task-1');
    expect(resultRow?.content).toBe('[任务结果] 抓gui｜已取消｜结果说明');
  });

  it('中英混排标题（stopped 投影）：提前停止的说明行同样用完整标题', async () => {
    await projectTerminalResult(makeTask({
      title: '抓取 docs 页面', shortName: '抓取do',
      stopped: { content: '已到步数上限，任务停止', kind: 'step_cap' },
    }), 'failed');

    const notes = stopNoteRows();
    expect(notes).toHaveLength(1);
    expect(notes[0].content).toBe('「抓取 docs 页面」：已到步数上限，任务停止');
  });

  it('纯中文短标题（2-4 字符）显示不变', async () => {
    await projectTerminalResult(makeTask({ title: '周报', shortName: '周报' }), 'cancelled');

    expect(stopNoteRows()[0].content).toBe('「周报」：这个后台任务已取消。');
  });

  it('中文界面遇到纯英文标题且短键是整词时用短键；英文界面（en）用完整英文标题', async () => {
    harness.locale = 'zh';
    await projectTerminalResult(makeTask({ title: 'Fetch GUI documentation', shortName: 'GUI' }), 'cancelled');
    expect(stopNoteRows()[0].content).toBe('「GUI」：这个后台任务已取消。');

    harness.messages.length = 0;
    harness.locale = 'en';
    await projectTerminalResult(makeTask({ title: 'Fetch GUI documentation', shortName: 'GUI' }), 'cancelled');
    expect(stopNoteRows()[0].content).toBe('"Fetch GUI documentation": This background task was cancelled.');
  });

  it('English UI preserves a Chinese title in the early-stop projection', async () => {
    harness.locale = 'en';
    await projectTerminalResult(makeTask({
      title: '抓取 GUI 文档', shortName: '抓取',
      stopped: { content: 'The task reached its step limit.', kind: 'step_cap' },
    }), 'failed');

    expect(stopNoteRows()[0].content).toBe('"抓取 GUI 文档": The task reached its step limit.');
  });

  it('English UI keeps the truncation mark inside the quotes in a directly recorded note', async () => {
    harness.locale = 'en';
    await recordBackgroundTaskStopNote('session-label', 'Fetch the GUI documentation pages and summarise', 'The task stopped.', {
      taskId: 'task-direct-en', kind: 'error',
    });

    expect(stopNoteRows()[0].content).toBe('"Fetch the GUI…": The task stopped.');
  });

  it('zh locale + English-only title + half-word short key falls back to the full title', async () => {
    harness.locale = 'zh';
    await projectTerminalResult(makeTask({ title: 'Fetch React docs into a weekly note', shortName: 'Reac' }), 'cancelled');
    const content = stopNoteRows()[0].content;
    expect(content).not.toContain('「Reac」');
    expect(content).toBe('「Fetch React docs into a…」：这个后台任务已取消。');
  });

  it('空标题退回短键，不出「」空名字', async () => {
    await projectTerminalResult(makeTask({ title: '   ', shortName: '抓取' }), 'cancelled');

    expect(stopNoteRows()[0].content).toBe('「抓取」：这个后台任务已取消。');
  });

  it('超长标题在词边界截断：截断点落在英文单词内部时退到上一个空白', async () => {
    // 前 16 个中文 + 空格 = 17 码点，第 18-30 码点是单词 documentation；24 码点处正在单词内部。
    const title = '抓取页面并整理归档到资料库里面去 documentation';
    await projectTerminalResult(makeTask({ title, shortName: '抓取3' }), 'cancelled');

    expect(stopNoteRows()[0].content).toBe('「抓取页面并整理归档到资料库里面去…」：这个后台任务已取消。');
  });

  it('超长纯中文标题：中文之间可直接下刀，24 码点后加「…」', async () => {
    const title = '一二三四五六七八九十'.repeat(3);
    await projectTerminalResult(makeTask({ title, shortName: '一二' }), 'cancelled');

    expect(stopNoteRows()[0].content).toBe(`「${'一二三四五六七八九十'.repeat(2)}一二三四…」：这个后台任务已取消。`);
  });

  it('recordBackgroundTaskStopNote 直调（后台子代理路径共用）：英文长标题同样词边界截断', async () => {
    await recordBackgroundTaskStopNote('session-label', 'Fetch the GUI documentation pages and summarise', '已停止', {
      taskId: 'task-direct', kind: 'error',
    });

    // 第 24 码点切在 pages 内部 → 退到上一个空白（GUI 之后）。
    expect(stopNoteRows()[0].content).toBe('「Fetch the GUI…」：已停止');
  });

  it('整段一个超长英文单词：退回硬截断，不给空名字', async () => {
    await recordBackgroundTaskStopNote('session-label', 'd'.repeat(30), '已停止', {
      taskId: 'task-word', kind: 'error',
    });

    expect(stopNoteRows()[0].content).toBe(`「${'d'.repeat(24)}…」：已停止`);
  });
});

describe('closing line of a background task whose file write was declined', () => {
  beforeEach(() => { harness.messages.length = 0; });

  const DETAIL = { zh: '你拒绝了这一步，任务已停止。', en: 'You declined this step, so the task was stopped.' };
  const close = async (locale: 'zh' | 'en', overrides: Partial<SessionCommandTask>) => {
    harness.locale = locale;
    await projectTerminalResult(makeTask({ title: 'Report', shortName: 'Report', detail: DETAIL[locale], ...overrides }), 'cancelled');
    return stopNoteRows()[0].content;
  };

  it.each([
    ['en', 'You declined the request to write “summary-d-en.md”. That step did not run, so it wrote nothing.',
      'The three-point summary was not saved to the requested file; I did read the weekly report and have the summary ready.',
      '"Report": You declined the request to write “summary-d-en.md”. That step did not run, so it wrote nothing. The three-point summary was not saved to the requested file; I did read the weekly report and have the summary ready.'],
    ['zh', '你拒绝了写入文件「__init__.py」。这一步没有执行，因此没有写入。', '- **周报**已读完，摘要在 `草稿` 里。\n第二行。',
      '「Report」：你拒绝了写入文件「__init__.py」。这一步没有执行，因此没有写入。周报已读完，摘要在 草稿 里。'],
    ['zh', '你拒绝了修改文件「a.md」。这一步没有执行，因此没有修改。', '', '「Report」：你拒绝了修改文件「a.md」。这一步没有执行，因此没有修改。'],
    ['zh', '你拒绝了写入文件「a.md」。这一步没有执行，因此没有写入。已读取「__init__.py」、「b」、「c」等 5 个文件。', '**网页**没有打开。',
      '「Report」：你拒绝了写入文件「a.md」。这一步没有执行，因此没有写入。已读取「__init__.py」、「b」、「c」等 5 个文件。网页没有打开。'],
    ['en', 'You declined the request to edit “a.md”. That step did not run, so it changed nothing. “__main__.py” was skipped too. Files read: “__init__.py”.', '',
      '"Report": You declined the request to edit “a.md”. That step did not run, so it changed nothing. “__main__.py” was skipped too. Files read: “__init__.py”.'],
    ['zh', '你拒绝了写入文件「a.md」。这一步没有执行，因此没有写入。另外跳过了「__main__.py」。', '',
      '「Report」：你拒绝了写入文件「a.md」。这一步没有执行，因此没有写入。另外跳过了「__main__.py」。'],
  ] as const)('%s: shows the declined file first, then the first line of the wrap-up', async (locale, receipt, wrapUp, expected) => {
    expect(await close(locale, { conclusion: `${receipt}\n${wrapUp}` })).toBe(expected);
  });

  it.each([
    ['en', 'You declined the request to write files. <think>internal</think>**Reading** worked.\nSecond line.',
      '"Report": You declined the request to write files. Reading worked.'],
    ['zh', '你拒绝了写入文件，<tool_call>{"name":"Write"}</tool_call>**周报**已读完。\n第二行。', '「Report」：你拒绝了写入文件，周报已读完。'],
  ] as const)('%s: a wrap-up that only opens like the host receipt is still cleaned and cut to one line', async (locale, conclusion, expected) => {
    expect(await close(locale, { conclusion })).toBe(expected);
  });

  const call = (id: string, name: string, file: string): Message => ({
    id: `call-${id}`, role: 'assistant', content: '', timestamp: 1, toolCalls: [{ id, name, arguments: { file_path: file } }],
  });
  // The real tool registry resolves which argument names the file.
  const settle = (first: [tool: string, file: string], finalText: string, artifactCount: number, locale: 'zh' | 'en') => resolveBackgroundRunTerminal({
    messages: [call('s1', ...first), call('w2', 'Write', '/outside/b.md'), { id: 'results', role: 'tool', content: '', timestamp: 2, toolResults: [
      { toolCallId: 's1', success: true },
      { toolCallId: 'w2', success: false, metadata: {
        hostReason: { code: HostReasonCode.PermissionDeniedByUser }, executionStarted: false, denialSource: 'user',
      } },
    ] }],
    finalText, artifactCount, workingDirectory: '/ws', locale,
  });

  it.each([
    ['en', 'failed', 'Reading was declined.', '"Report": You declined the request to write “b.md”. That step did not run, so it wrote nothing. Files read: “周报.md”.'],
    ['en', 'partial', 'Reading was declined.', '"Report": You declined the request to write “b.md”. That step did not run, so it wrote nothing. Files read: “周报.md”.'],
    ['zh', 'failed', '读取被拒绝。', '「Report」：你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。已读取「周报.md」。'],
    ['zh', 'partial', '读取被拒绝。', '「Report」：你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。已读取「周报.md」。'],
  ] as const)('%s %s: a declined write is never shown as a declined read', async (locale, status, wrapUp, expected) => {
    const terminal = settle(['Read', '/ws/周报.md'], `__NEO_TASK_OUTCOME__{"status":"${status}"}\n${wrapUp}`, 0, locale);
    if (terminal.type !== 'task_cancelled') throw new Error(`unexpected ${terminal.type}`);
    expect(await close(locale, terminal.data)).toBe(expected);
  });

  it.each([
    ['en', 'Both files were saved.', 'Saved “a.md”. You declined the request to write “b.md”. That step did not run, so it wrote nothing.'],
    ['zh', '两份都已保存。', '已保存「a.md」。 你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。'],
  ] as const)('%s: the result row of a completed task names the declined file, not the false claim', async (locale, claim, expected) => {
    const terminal = settle(['Write', '/outside/a.md'], claim, 1, locale);
    if (terminal.type !== 'task_completed') throw new Error(`unexpected ${terminal.type}`);
    harness.locale = locale;
    await projectTerminalResult(makeTask({ detail: terminal.data.conclusion, resultText: terminal.data.conclusion }), 'completed');
    const content = harness.messages.find((row) => row.id === 'session-task-result-task-1')?.content.replace(/\s+/g, ' ');
    expect(content).toContain(expected);
    expect(content).not.toContain(claim);
  });

  // The two sequences where an unrelated failure let the helper's false sentence back in, and the same two without that failure.
  const settleSteps = (steps: Array<[tool: string, file: string, outcome: 'ok' | 'failed' | 'declined']>, wrapUp: string, locale: 'zh' | 'en') => resolveBackgroundRunTerminal({
    messages: steps.flatMap(([tool, file, outcome], index): Message[] => [call(`s${index}`, tool, file), {
      id: `r${index}`, role: 'tool', content: '', timestamp: 2, toolResults: [{
        toolCallId: `s${index}`, success: outcome === 'ok', ...(outcome === 'failed' ? { error: 'disk full', metadata: { executionStarted: true } } : {}),
        ...(outcome === 'declined' ? { metadata: {
          hostReason: { code: HostReasonCode.PermissionDeniedByUser }, executionStarted: false, denialSource: 'user',
        } } : {}),
      }],
    }]),
    finalText: `__NEO_TASK_OUTCOME__${JSON.stringify({ status: 'partial', reason: wrapUp })}\n${wrapUp}`,
    artifactCount: 0, workingDirectory: '/ws', locale,
  });

  it.each([
    ['en', true, '"Report": You declined the request to write “b.md”. That step did not run, so it wrote nothing. “__init__.py” could not be saved. Files read: “report.md”.'],
    ['en', false, '"Report": You declined the request to write “b.md”. That step did not run, so it wrote nothing. Files read: “report.md”.'],
    ['zh', true, '「Report」：你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。「__init__.py」保存失败。已读取「report.md」。'],
    ['zh', false, '「Report」：你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。已读取「report.md」。'],
  ] as const)('%s, unrelated failure %s: the closing line never says that a finished read was declined', async (locale, failure, expected) => {
    const terminal = settleSteps([...(failure ? [['Write', '/ws/__init__.py', 'failed'] as [string, string, 'failed']] : []),
      ['Read', '/ws/report.md', 'ok'], ['Write', '/outside/b.md', 'declined']], { en: 'Reading was declined.', zh: '读取被拒绝。' }[locale], locale);
    if (terminal.type !== 'task_cancelled') throw new Error(`unexpected ${terminal.type}`);
    expect(await close(locale, terminal.data)).toBe(expected);
  });

  it.each([
    ['en', true, 'Saved “a.md”. You declined the request to write “b.md”. That step did not run, so it wrote nothing. “c.md” could not be saved.'],
    ['en', false, 'Saved “a.md”. You declined the request to write “b.md”. That step did not run, so it wrote nothing.'],
    ['zh', true, '已保存「a.md」。你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。「c.md」保存失败。'],
    ['zh', false, '已保存「a.md」。你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。'],
  ] as const)('%s, unrelated failure %s: the result row and stop note of a partly done task hold receipts only', async (locale, failure, expected) => {
    const claim = { en: 'Reading was declined', zh: '读取被拒绝' }[locale];
    const terminal = settleSteps([...(failure ? [['Write', '/ws/c.md', 'failed'] as [string, string, 'failed']] : []),
      ['Write', '/ws/a.md', 'ok'], ['Write', '/outside/b.md', 'declined']], `${claim}.`, locale);
    if (terminal.type !== 'task_error') throw new Error(`unexpected ${terminal.type}`);
    const { error, rawDetail, outcome } = terminal.data;
    harness.locale = locale;
    await projectTerminalResult(makeTask({ detail: error, rawDetail, outcome, resultText: [error, rawDetail].filter(Boolean).join('\n\n'),
      stopped: { content: error, kind: 'error' } }), 'failed');
    expect(harness.messages).toHaveLength(2);
    for (const row of harness.messages) expect(row.content).toContain(expected);
    expect(JSON.stringify(harness.messages)).not.toContain(claim);
  });

  // An action nobody asked for, and a save the receipts contradict, with and without the unrelated failure.
  it.each([
    ['en', 'You declined to delete b.md.'], ['en', 'With your approval, I saved b.md.'],
    ['zh', '你拒绝了删除 b.md。'], ['zh', '经你批准，我已保存 b.md。'],
  ] as const)('%s: the user never reads a claim the receipts do not prove (%s)', async (locale, claim) => {
    const { receipt, failure, read, saved } = {
      en: { receipt: 'You declined the request to write “b.md”. That step did not run, so it wrote nothing.', failure: ' “c.md” could not be saved.',
        read: ' Files read: “report.md”.', saved: 'Saved “a.md”. ' },
      zh: { receipt: '你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。', failure: '「c.md」保存失败。', read: '已读取「report.md」。', saved: '已保存「a.md」。' },
    }[locale];
    for (const failed of [true, false]) {
      const first: Parameters<typeof settleSteps>[0] = failed ? [['Write', '/ws/c.md', 'failed']] : [];
      const stopped = settleSteps([...first, ['Read', '/ws/report.md', 'ok'], ['Write', '/outside/b.md', 'declined']], claim, locale);
      if (stopped.type !== 'task_cancelled') throw new Error(`unexpected ${stopped.type}`);
      harness.messages.length = 0;
      expect(await close(locale, stopped.data)).toBe(`${{ en: '"Report": ', zh: '「Report」：' }[locale]}${receipt}${failed ? failure : ''}${read}`);

      const partly = settleSteps([...first, ['Write', '/ws/a.md', 'ok'], ['Write', '/outside/b.md', 'declined']], claim, locale);
      if (partly.type !== 'task_error') throw new Error(`unexpected ${partly.type}`);
      const { error, rawDetail, outcome } = partly.data;
      harness.messages.length = 0;
      await projectTerminalResult(makeTask({ detail: error, rawDetail, outcome, resultText: [error, rawDetail].filter(Boolean).join('\n\n'),
        stopped: { content: error, kind: 'error' } }), 'failed');
      expect(harness.messages).toHaveLength(2);
      for (const row of harness.messages) expect(row.content).toContain(`${saved}${receipt}${failed ? failure : ''}`);
      expect(JSON.stringify(harness.messages)).not.toContain(claim.replace(/[.。]$/, ''));
    }
  });

  it.each([
    ['en', 'c.md could not be written because the disk is full.', '"Report": You declined the request to write “b.md”. That step did not run, so it wrote nothing. Files read: “report.md”. c.md could not be written because the disk is full.'],
    ['zh', 'c.md 没有写成，磁盘满了。', '「Report」：你拒绝了写入文件「b.md」。这一步没有执行，因此没有写入。已读取「report.md」。c.md 没有写成，磁盘满了。'],
  ] as const)('%s: an account of the failure that its receipt proves stays in the closing line', async (locale, account, expected) => {
    const terminal = settleSteps([['Write', '/ws/c.md', 'failed'], ['Read', '/ws/report.md', 'ok'], ['Write', '/outside/b.md', 'declined']], account, locale);
    if (terminal.type !== 'task_cancelled') throw new Error(`unexpected ${terminal.type}`);
    expect(await close(locale, terminal.data)).toBe(expected);
  });

  it('keeps a wrap-up without a host receipt, and a manual stop, as they were', async () => {
    expect(await close('en', { conclusion: '- **Reading** was declined.\nMore.' })).toBe('"Report": Reading was declined.');
    harness.messages.length = 0;
    expect(await close('en', { detail: undefined, conclusion: undefined })).toBe('"Report": This background task was cancelled.');
  });
});
