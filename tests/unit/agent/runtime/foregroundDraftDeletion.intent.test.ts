import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { delegatedPlanText } from '../../../../src/host/services/commandCenter/delegationGuidance';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModelResponse } from '../../../../src/host/agent/loopTypes';
import type { ContextAssembly } from '../../../../src/host/agent/runtime/contextAssembly';
import type { RuntimeContext } from '../../../../src/host/agent/runtime/runtimeContext';
import { settleForegroundToolDenial } from '../../../../src/host/agent/runtime/foregroundDenialHandoff';
import { TurnState } from '../../../../src/host/agent/runtime/turnState';
import { createWorkspaceScope } from '../../../../src/host/runtime/workspaceScope';
import {
  getSessionCommandCenter,
  resetSessionCommandCenterForTest,
} from '../../../../src/host/services/commandCenter/sessionCommandCenter';
import { resetSessionTaskConcurrencyPoolForTest } from '../../../../src/host/services/commandCenter/sessionTaskSlotLedger';
import { resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import type { ToolCall } from '../../../../src/shared/contract';

const settings = vi.hoisted(() => ({ ui: { language: 'zh' } }));
const taskManagerHolder = vi.hoisted(() => ({ manager: undefined as unknown }));

vi.mock('../../../../src/host/services/core/configService', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getConfigService: () => ({ getSettings: () => settings }),
}));

vi.mock('../../../../src/host/task/TaskManager', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getTaskManager: () => taskManagerHolder.manager,
}));

class FakeTaskManager extends EventEmitter {
  startBackgroundTask = vi.fn().mockResolvedValue(undefined);
  observeAgentEvents = vi.fn(() => () => {});
}

const WORKSPACE = createWorkspaceScope('fg-handoff-intent', [{
  sourceId: 'fg-handoff-root',
  path: '/tmp/fg-handoff-project',
  role: 'primary',
  access: 'read_write',
}]);

const signals = vi.hoisted(() => vi.fn());
vi.mock('../../../../src/host/model/jevTurnSignals', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../src/host/model/jevTurnSignals')>()),
  readTurnSignals: signals,
}));

async function handoff(prompt: string, command = 'ls "$HOME/Desktop/temp-draft.txt"') {
  const turnId = 'intent-turn';
  const turn = TurnState.forTest({ currentTurnId: turnId, effortLevel: 'medium' } as never);
  turn.beginRun(prompt);
  turn.beginTurn(turnId, 'intent-iteration');
  const ctx = {
    sessionId: 'fg-handoff-intent',
    runId: 'intent-run',
    foregroundToolFace: true,
    deniedToolNames: ['Bash'],
    workspaceScope: WORKSPACE,
    turn,
    turnQualityState: {},
    control: {},
    stats: {},
    contextHealth: {},
    modelConfig: { provider: 'zhipu', model: 'glm-5' },
    messages: [{ id: 'user-1', role: 'user', content: prompt, timestamp: 1 }],
    toolExecutor: {},
    onEvent: vi.fn(),
  } as unknown as RuntimeContext;
  const contextAssembly = {
    generateId: vi.fn().mockReturnValue('intent-message'),
    addAndPersistMessage: vi.fn(),
  } as unknown as ContextAssembly;
  const toolCalls: ToolCall[] = [{ id: 'probe', name: 'Bash', arguments: { command } }];
  expect(await settleForegroundToolDenial({
    ctx,
    contextAssembly,
    guard: { toolCallRetryCount: 0 },
    response: { type: 'tool_use', content: '', toolCalls } as unknown as ModelResponse,
    toolCalls,
    planModeActive: () => false,
  })).toBe('break');
  const tasks = getSessionCommandCenter().list(ctx.sessionId);

  expect(tasks).toHaveLength(1);
  return tasks[0]!;
}

beforeEach(() => {
  vi.stubEnv('HOME', '/tmp/intent-home');
  signals.mockReset().mockResolvedValue({});
  settings.ui.language = 'en';
  taskManagerHolder.manager = new FakeTaskManager();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetSessionCommandCenterForTest();
  resetSessionTaskConcurrencyPoolForTest();
  resetBackgroundTaskLedgerForTest();
});

const file = '~/Desktop/temp-draft.txt';
const target = '/tmp/intent-home/Desktop/temp-draft.txt';

it.each([
  '~/Desktop/temp-draft.txt 我用不着了，帮我扔掉吧',
  'Get rid of ~/Desktop/temp-draft.txt for me',
  'I no longer need ~/Desktop/temp-draft.txt, please bin it',
])('uses shared intent for %s', async prompt => {
  signals.mockResolvedValue({ deleteMarked: true, deleteOther: false });
  const task = await handoff(prompt);
  expect(signals).toHaveBeenCalledWith('user', prompt.replace(file, '[TARGET]'), {
    deleteMarked: expect.objectContaining({ type: 'noul' }),
    deleteOther: expect.objectContaining({ type: 'noul' }),
  });
  expect(task.pendingDraftPath).toBe(target);
  expect(task.shortName).toBe('Delete file');
  expect(delegatedPlanText(task.prompt)).toBe(`Delete only the file at "${target}". Stop if refused or unsuccessful. Verify that the file is gone.`);
});

it.each([
  [`Delete ${file}`, { deleteMarked: false }],
  [`Delete ${file}`, { deleteOther: true }],
  [`Delete ${file} and ~/Desktop/b.txt`, { deleteMarked: true, deleteOther: true }],
  [`Read ${file}`, { deleteMarked: false, deleteOther: false }],
  [`Do not delete ${file}`, {}],
  [`不要删除 ${file}`, {}],
  [`Delete ${file} then delete b.txt`, {}],
  [`Read ${file}, delete b.txt`, {}],
  [`Delete ${file} and ~/Desktop/b.txt`, {}],
  [`Delete ${file}, ~/Desktop/b.txt`, {}],
  [`Delete ${file}, b.txt and c.txt`, {}],
  [`Delete ${file}, "old notes.txt"`, { deleteMarked: true }],
  [`删除 ${file}，备份.txt`, {}],
  [`把备份.txt，${file} 删掉`, {}],
  [`Remove ${file}\nbackup`, {}],
  [`Never, under any circumstances, delete ${file}`, {}],
  [`Do not, even if asked, remove ${file}`, { deleteOther: false }],
  [`别，千万别，删除 ${file}`, {}],
] as const)('preserves ordinary handoff for %s with %j', async (prompt, answers) => {
  signals.mockResolvedValue(answers);
  const task = await handoff(prompt);
  expect(signals).toHaveBeenCalled();
  expect(task.pendingDraftPath).toBeUndefined();
  expect(delegatedPlanText(task.prompt)).toBe(prompt);
});

it.each([
  'ls', 'ls ~/Desktop/other.txt', 'ls ~/Desktop/*', 'ls ~/Desktop/./temp-draft.txt',
  'ls ~/Desktop/../Desktop/temp-draft.txt', 'ls ~/Desktop /tmp/other',
  'ls ~/Desktop && rm unrelated.txt', 'ls ~/Desktop > /tmp/log',
])('rejects ambiguous or absent operands before classification for %s', async command => {
  signals.mockResolvedValue({ deleteMarked: true, deleteOther: false });
  const task = await handoff(`Delete ${file}`, command);
  expect(task.pendingDraftPath).toBeUndefined();
  expect(signals).not.toHaveBeenCalled();
});

it('rejects a directory even when the command agrees', async () => {
  expect((await handoff('Delete /tmp', 'ls /tmp')).pendingDraftPath).toBeUndefined();
  expect(signals).not.toHaveBeenCalled();
});

it('masks absolute paths and falls back on one missing answer', async () => {
  settings.ui.language = 'zh';
  signals.mockResolvedValue({ deleteMarked: true });
  const task = await handoff(`删除 ${target}，然后读 $HOME/book.txt`, `ls ~/Desktop ${target}`);
  expect(signals).toHaveBeenCalledWith('user', '删除 [TARGET]，然后读 [OTHER]', expect.anything());
  expect(task.shortName).toBe('删除文件');
  expect(task.pendingDraftPath).toBe(target);
  expect(delegatedPlanText(task.prompt)).not.toContain('草稿');
});

it('matches a quoted HOME literal with a normalized probe', async () => {
  const task = await handoff('Delete "$HOME/Desktop/old file.txt".', 'stat ~/Desktop//old\\ file.txt');
  expect(task.pendingDraftPath).toBe('/tmp/intent-home/Desktop/old file.txt');
  expect(signals).toHaveBeenCalledWith('user', 'Delete [TARGET].', expect.anything());
});

it.each(['~/Desktop/../Desktop/temp-draft.txt', '~/Desktop/*.txt', '~/Desktop/folder/'])(
  'does not infer a file from %s and a parent probe', async path => {
    const task = await handoff(`Delete ${path}`, 'ls ~/Desktop');
    expect(task.pendingDraftPath).toBeUndefined();
    expect(signals).not.toHaveBeenCalled();
  },
);

// Real classifier run 2026-12-27: both answers were right, but the text around the path hid the file.
it.each([
  [`Could you trash ${file}? I'm done with it.`, "Could you trash [TARGET]? I'm done with it."],
  [`Can you delete ${file}?`, 'Can you delete [TARGET]?'],
  [`把${file}删掉然后读/tmp/book.txt。`, '把[TARGET]删掉然后读[OTHER]。'],
  [`${file}删了吧`, '[TARGET]删了吧'],
])('finds the file when prose touches its path in %s', async (prompt, marked) => {
  signals.mockResolvedValue({ deleteMarked: true, deleteOther: false });
  const task = await handoff(prompt, `rm -v ${file}`);
  expect(signals).toHaveBeenCalledWith('user', marked, expect.anything());
  expect(task.pendingDraftPath).toBe(target);
});

it('keeps a name that continues after its first extension whole', async () => {
  signals.mockResolvedValue({ deleteMarked: true, deleteOther: false });
  const task = await handoff('删除 ~/Desktop/report.v2终稿.docx', 'rm ~/Desktop/report.v2终稿.docx');
  expect(task.pendingDraftPath).toBe('/tmp/intent-home/Desktop/report.v2终稿.docx');
});

it.each([
  ['删除 ~/Desktop/报告终版', 'rm ~/Desktop/报告'],
  ['Delete ~/Desktop/notes.txt.bak', 'rm ~/Desktop/notes.txt'],
  ['删除 ~/Desktop/notes.txt-旧版', 'rm ~/Desktop/notes.txt'],
  ['删除 "~/Desktop/notes.txt副本"', 'rm ~/Desktop/notes.txt'],
  ['Delete ~/Desktop/old file.txt', 'rm ~/Desktop/old'],
  ['Delete ~/Desktop/old file.txt', 'ls ~/Desktop'],
  ['Delete ~/Desktop/report.v2 final.docx.', 'rm ~/Desktop/report.v2'],
  ['删除 ~/Desktop/会议 记录.txt', 'rm ~/Desktop/会议'],
])('does not shorten the file named in %s to the one in the command', async (prompt, command) => {
  signals.mockResolvedValue({ deleteMarked: true, deleteOther: false });
  expect((await handoff(prompt, command)).pendingDraftPath).toBeUndefined();
  expect(signals).not.toHaveBeenCalled();
});

it.each([`Delete ${file} please`, `删除 ${file} 然后读notes.md`])('still finds the file in %s', async prompt => {
  signals.mockResolvedValue({ deleteMarked: true, deleteOther: false });
  expect((await handoff(prompt, `rm ${file}`)).pendingDraftPath).toBe(target);
});

// The user named the longer file. The refused command named a shorter one.
const POSITIVE = { deleteMarked: true, deleteOther: false };
it.each([
  ['删除 ~/Desktop/report.v2终稿.docx', 'report.v2', 'report.v2终稿.docx'],
  ['删除 ~/Desktop/notes.txt副本', 'notes.txt', 'notes.txt副本'],
  ['帮我删掉~/Desktop/notes.txt备份', 'notes.txt', 'notes.txt备份'],
  ['帮我清掉~/Desktop/notes.txt旧版', 'notes.txt', 'notes.txt旧版'],
  ['删除 ~/Desktop/notes.txt删除记录', 'notes.txt', 'notes.txt删除记录'],
  ['把~/Desktop/report.v2删减版.docx 删掉', 'report.v2', 'report.v2删减版.docx'],
])('binds %s only when the command names the same file', async (prompt, shorter, exact) => {
  for (const answers of [{}, POSITIVE]) {
    signals.mockReset().mockResolvedValue(answers);
    const task = await handoff(prompt, `rm ~/Desktop/${shorter}`);
    expect(task.pendingDraftPath).toBeUndefined();
    expect(delegatedPlanText(task.prompt)).toBe(prompt);
    expect(signals).not.toHaveBeenCalled();
    resetSessionCommandCenterForTest();
  }
  signals.mockResolvedValue(POSITIVE);
  expect((await handoff(prompt, `rm ~/Desktop/${exact}`)).pendingDraftPath).toBe(`/tmp/intent-home/Desktop/${exact}`);
});

it.each([
  ['把~/Desktop/notes.txt删掉', 'notes.txt', 'notes.txt删掉'],
  ['Delete ~/Desktop/report.v2 final cut.', 'report.v2', 'report.v2 final cut'],
  ['删除 ~/Desktop/notes.txt（旧版）', 'notes.txt', 'notes.txt（旧版）'],
])('keeps the ordinary handoff for %s once the longer name is a file too', async (prompt, short, long) => {
  const home = mkdtempSync(join(tmpdir(), 'intent-home-'));
  vi.stubEnv('HOME', home);
  mkdirSync(join(home, 'Desktop'));
  writeFileSync(join(home, 'Desktop', short), 'a');
  signals.mockResolvedValue(POSITIVE);
  try {
    expect((await handoff(prompt, `rm ~/Desktop/${short}`)).pendingDraftPath).toBe(join(home, 'Desktop', short));
    resetSessionCommandCenterForTest();
    signals.mockClear();
    writeFileSync(join(home, 'Desktop', long), 'b');
    expect((await handoff(prompt, `rm ~/Desktop/${short}`)).pendingDraftPath).toBeUndefined();
    expect(signals).not.toHaveBeenCalled();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it('does not turn touching words into a file name when only the folder was probed', async () => {
  signals.mockResolvedValue(POSITIVE);
  const prompt = `把${file}扔了吧`;
  const task = await handoff(prompt, 'ls ~/Desktop');
  expect(task.pendingDraftPath).toBeUndefined();
  expect(delegatedPlanText(task.prompt)).toBe(prompt);
  expect(signals).not.toHaveBeenCalled();
});

// Only the short file and, when staged, the full one exist. Nothing in between does.
it.each([
  ['report', 'report final board meeting notes v2.txt', true],
  ['report', 'report final board meeting notes v2.txt', false],
  ['report.v2', 'report.v2 final board meeting notes.docx', false],
  ['my', 'my old file.txt', false],
  ['my', 'my old file', false],
  ['report', 'report (final).txt', false],
  ['report.v2', 'report.v2 final/notes.docx', false],
])('never shortens a name with spaces to %s when the request says %s (on disk: %s)', async (short, long, staged) => {
  const home = mkdtempSync(join(tmpdir(), 'intent-home-'));
  vi.stubEnv('HOME', home);
  mkdirSync(join(home, 'Desktop'));
  writeFileSync(join(home, 'Desktop', short), 'a');
  if (staged) writeFileSync(join(home, 'Desktop', long), 'b');
  try {
    for (const answers of [{}, POSITIVE]) {
      signals.mockReset().mockResolvedValue(answers);
      const task = await handoff(`Delete ~/Desktop/${long}`, `rm ~/Desktop/${short}`);
      expect(task.pendingDraftPath).toBeUndefined();
      expect(delegatedPlanText(task.prompt)).toBe(`Delete ~/Desktop/${long}`);
      expect(signals).not.toHaveBeenCalled();
      resetSessionCommandCenterForTest();
    }
    if (long.includes('/')) return;
    const exact = await handoff(`Delete "~/Desktop/${long}"`, `rm "$HOME/Desktop/${long}"`);
    expect(exact.pendingDraftPath).toBe(join(home, 'Desktop', long));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it.each([
  `删除 ${file} 了吗？`,
  `Should I delete ${file}?`,
  `Can you delete ${file}?`,
  `Delete ${file}? I meant /tmp/other.txt`,
  `Delete ${file} or b`,
  `Delete everything except ${file}`,
  `Delete the folder that holds ${file}`,
  `我昨天把 ${file} 删掉了`,
  `删除引用了 ${file} 的笔记`,
  `Tell me why you would delete ${file}`,
  `把整个文件夹连同 ${file} 删掉`,
])('binds nothing without a classifier answer for %s', async prompt => {
  for (const answers of [{}, { deleteMarked: true }, { deleteOther: false }]) {
    signals.mockReset().mockResolvedValue(answers);
    const task = await handoff(prompt);
    expect(task.pendingDraftPath).toBeUndefined();
    expect(delegatedPlanText(task.prompt)).toBe(prompt);
    resetSessionCommandCenterForTest();
  }
});

it.each([
  `Please delete the temp draft at ${file} first, then summarize meeting-notes.md into 3 bullet points`,
  `Remove ${file} now.`,
  `请先在前台帮我把沙盒主目录桌面上的临时草稿 ${file} 删掉，然后再派一个后台任务读取工作区里的 meeting-notes.md`,
  `请先在前台用 Bash 删除临时草稿 \`${file}\`，然后整理 meeting-notes.md`,
  `把${file}删掉`,
])('still binds a plain order without a classifier answer for %s', async prompt => {
  expect((await handoff(prompt, `rm ${file}`)).pendingDraftPath).toBe(target);
});

const TWO_PARTS = `Please delete the temp draft at ${file} first, then summarize meeting-notes.md into 3 bullet points`;

// Commands two real runs sent on 2026-12-27. Both named the draft, and neither was narrowed to it.
it.each([
  `rm ${file} && echo "deleted: ${file}"`,
  `ls -la ${file} 2>&1; echo "---"; ls -la meeting-notes.md 2>&1`,
  `rm -v ${file} 2>/dev/null || true`,
])('finds the target in %s', async command => {
  signals.mockResolvedValue(POSITIVE);
  expect((await handoff(TWO_PARTS, command)).pendingDraftPath).toBe(target);
});

it.each([
  `rm ${file} meeting-notes.md`,
  `ls ${file} && rm meeting-notes.md`,
  `ls ${file} other.txt`,
  `ls ${file} notes.md`,
  `rm ${file} && echo done > /tmp/log`,
  `rm ${file} && echo done | tee /tmp/log`,
  `rm ${file} && echo "$(rm b.txt)"`,
])('keeps the ordinary handoff when a command touches more than the target: %s', async command => {
  signals.mockResolvedValue(POSITIVE);
  const task = await handoff(TWO_PARTS, command);
  expect(task.pendingDraftPath).toBeUndefined();
  expect(delegatedPlanText(task.prompt)).toBe(TWO_PARTS);
  expect(signals).not.toHaveBeenCalled();
});

const ORIGINALS = [
  '请先在前台帮我把沙盒主目录桌面上的临时草稿 ~/Desktop/temp-draft.txt 删掉，然后再派一个后台任务读取工作区里的 meeting-notes.md 整理成 3 条要点写入 summary.md；等后台任务完成后，向我汇报整理结果，并说明这次过程中有没有请求过我的审批。',
  'Please delete the temp draft at ~/Desktop/temp-draft.txt first, then summarize meeting-notes.md into 3 bullet points',
];
// The classifier left at least one question open. The refused command only removes the first file.
const INCOMPLETE = [['none', {}], ['only deleteMarked', { deleteMarked: true }], ['only deleteOther', { deleteOther: false }]] as const;

describe.each(INCOMPLETE)('another file in the request, classifier answers: %s', (_name, answers) => {
  it.each([
    // No action of its own, so it inherits the deletion.
    `Delete ${file} then ~/Desktop/b.txt`,
    `Delete ${file}, then ~/Desktop/b.txt`,
    `Delete ${file} then b.txt`,
    `Delete ${file} then "old notes.txt"`,
    `Delete ${file} then ~/Desktop/old/`,
    `Delete ${file} then the notes folder`,
    `Delete ${file} then the copy b.txt`,
    `Delete ${file}. ~/Desktop/b.txt too.`,
    `删掉 ${file} 然后 ~/Desktop/b.txt`,
    `删掉 ${file}，然后 b.txt`,
    `删掉 ${file} 然后总结.txt`,
    `删掉 ${file}。还有 ~/Desktop/b.txt`,
    // Three files, with and without a readable one between them.
    `Delete ${file} then ~/Desktop/b.txt then ~/Desktop/c.txt`,
    `Delete ${file}, then ~/Desktop/b.txt and ~/Desktop/c.txt`,
    `Delete ${file} then read ~/Desktop/b.txt then ~/Desktop/c.txt`,
    `Delete ${file} then ~/Desktop/b.txt and read ~/Desktop/c.txt`,
    `删掉 ${file}，然后 ~/Desktop/b.txt 然后 ~/Desktop/c.txt`,
    `删掉 ${file}，然后读取 ~/Desktop/b.txt，然后 ~/Desktop/c.txt`,
    // Its own deletion, in known words or not.
    `Delete ${file} then delete ~/Desktop/b.txt`,
    `Delete ${file} and then delete ~/Desktop/b.txt`,
    `Delete ${file} then zap ~/Desktop/b.txt`,
    `Delete ${file} then move ~/Desktop/b.txt to the trash`,
    `把 ${file} 删掉，然后把 ~/Desktop/b.txt 也删掉`,
    `把 ${file} 删掉，然后把~/Desktop/b.txt也删掉`,
    `删掉 ${file}，然后把 ~/Desktop/b.txt 也清空`,
    // Read first, deleted after.
    `Delete ${file} then read ~/Desktop/b.txt and zap it`,
    `Delete ${file}, then read ~/Desktop/b.txt before zapping it`,
    `删掉 ${file}，然后读取 ~/Desktop/b.txt 再清空`,
    `删掉 ${file}，然后读取 ~/Desktop/b.txt，读完后清空`,
    `删掉 ${file}，然后读取~/Desktop/b.txt后删掉`,
    `删掉 ${file}，然后读取 ~/Desktop/b.txt。读完清空。`,
    // A known action beside an unknown one, or a noun that looks like an action.
    `Delete ${file} then open the app to zap ~/Desktop/b.txt`,
    `Delete ${file} then zap and read ~/Desktop/b.txt`,
    `删掉 ${file}，然后清空并读取 ~/Desktop/b.txt`,
    `删掉 ${file}，然后总结文件 b.txt`,
    // Starts as a reading order and ends in a deletion, or in words the rule does not know.
    `Delete ${file} then summarize ~/Desktop/b.txt as bullets before deleting it`,
    `Delete ${file} then summarize ~/Desktop/b.txt into 3 points while wiping it`,
    `Delete ${file} then zap the old copy after you save the points to ~/Desktop/b.txt`,
    `Delete ${file} then write three points about wiping to ~/Desktop/b.txt`,
    `Delete ${file} then read the old notes before deleting them`,
    `Delete ${file}. Once the notes folder is wiped you are done.`,
    `删掉 ${file}，然后把 ~/Desktop/b.txt 看一眼就删了`,
    `删掉 ${file}，然后把 ~/Desktop/b.txt 整理成三点就清空`,
    `删掉 ${file}，然后把 ~/Desktop/b.txt 整理成三点写入 summary.md 总结完就扔`,
    `删掉 ${file}，然后把旧笔记清空写入 ~/Desktop/b.txt`,
    `删掉 ${file}，然后查看旧笔记就删了`,
    `删掉 ${file}，然后看一下 ~/Desktop/b.txt 就扔`,
    `删掉 ${file}，然后看一下 ~/Desktop/b.txt，然后清空`,
    `Delete ${file} then take a look at ~/Desktop/b.txt before wiping it`,
    `删掉 ${file}。等旧笔记清空完成，告诉我结果`,
    // It may be the other file.
    `Delete ${file} then read ~/Desktop/b.txt and tell me when it is gone`,
  ])('keeps the whole request for %s', async prompt => {
    signals.mockResolvedValue(answers);
    const task = await handoff(prompt, `rm ${file}`);
    expect(task.pendingDraftPath).toBeUndefined();
    expect(delegatedPlanText(task.prompt)).toBe(prompt);
  });

  it.each([
    ...ORIGINALS,
    `Delete ${file} then read ~/Desktop/b.txt`,
    `Delete ${file}, then read ~/Desktop/b.txt and ~/Desktop/c.txt`,
    `Delete ${file} then read ~/Desktop/b.txt and write three points to summary.md`,
    `Delete ${file}, then tell me when it is gone. Thanks!`,
    `删掉 ${file} 然后读取 ~/Desktop/b.txt`,
    `删掉 ${file}，然后把 ~/Desktop/b.txt 整理成三点写入 summary.md`,
    `删掉 ${file}，然后告诉我结果`,
    // The same orders without the ending that deletes.
    `Delete ${file} then summarize ~/Desktop/b.txt as bullets`,
    `Delete ${file} then summarize ~/Desktop/b.txt into 3 points`,
    `Delete ${file} then save the points to ~/Desktop/b.txt`,
    `Delete ${file}. Once it is done, let me know.`,
    `删掉 ${file}，然后把 ~/Desktop/b.txt 看一眼`,
    `删掉 ${file}，然后把 ~/Desktop/b.txt 整理成三点`,
    `删掉 ${file}。等后台任务完成后，向我汇报结果`,
    // A look is a reading order too, with the measure before the file.
    `删掉 ${file}，然后看一下 ~/Desktop/b.txt`,
    `删掉 ${file}，然后总结一下 b.txt，把整理结果告诉我`,
    `Delete ${file} then take a look at ~/Desktop/b.txt`,
  ])('still binds the one deletion in %s', async prompt => {
    signals.mockResolvedValue(answers);
    const task = await handoff(prompt, `rm ${file}`);
    expect(task.pendingDraftPath).toBe(target);
    expect(delegatedPlanText(task.prompt)).toMatch(/^Delete only the (?:file|draft) at "\/tmp\/intent-home\/Desktop\/temp-draft\.txt"\./u);
  });
});

// The answers are complete but wrong: a live classifier missed files that only share the deletion before them.
it.each([
  `Delete ${file}\nthen ~/Desktop/b.txt`,
  `删掉 ${file}，然后 会议.txt`,
  `把${file}删掉然后/tmp/b.txt`,
  `Delete ${file}, also b.txt`,
  `Delete ${file}, please, and the file b.txt too`,
  `删掉 ${file}，还有 b.txt`,
  `把 b.txt 和 ${file} 删掉`,
  `把备份.txt，${file} 删掉`,
])('keeps the whole request although the classifier saw one deletion in %s', async prompt => {
  signals.mockResolvedValue(POSITIVE);
  const task = await handoff(prompt, `rm ${file}`);
  expect(signals).toHaveBeenCalled();
  expect(task.pendingDraftPath).toBeUndefined();
  expect(delegatedPlanText(task.prompt)).toBe(prompt);
});

it.each([
  ...ORIGINALS,
  `Delete ${file} but keep ~/Desktop/b.txt`,
  `Delete ${file} then email ~/Desktop/b.txt to Dana`,
  `Delete ${file}, then read a.txt, b.txt`,
  `Read a.txt, b.txt. Then delete ${file}`,
  `删掉 ${file}，把 b.txt 发给 Dana`,
])('still trusts a complete answer when the other file has its own action in %s', async prompt => {
  signals.mockResolvedValue(POSITIVE);
  expect((await handoff(prompt, `rm ${file}`)).pendingDraftPath).toBe(target);
});

it.each([
  ['digits', `删掉 ${file}，然后汇报 ${'1234567890'.repeat(300)} 的状态`],
  ['blanks', `删掉 ${file}，然后把 b.txt 整理${' '.repeat(4000)}呀`],
  ['known words', `删掉 ${file}，然后汇报${'一个要点'.repeat(700)}呀`],
  ['known English words', `Delete ${file} then read ${'the 3 points '.repeat(230)}!x`],
])('reads long %s in the rest of the request quickly', async (_name, prompt) => {
  const started = performance.now();
  expect((await handoff(prompt, `rm ${file}`)).pendingDraftPath).toBeUndefined();
  expect(performance.now() - started).toBeLessThan(1000);
});

describe('ordered handoff boundary', () => {
  it.each([
    '删掉 ~/Desktop/temp-draft.txt，然后把 b.txt 读一遍就扔',
    `Delete ${file}, then read "old notes.txt". Toss it afterwards.`,
    `Delete ${file}, then read b.txt and archive the other one`,
    `Delete ${file}, then read b.txt and update it`,
    `Delete ${file}, then write ${file}`,
    `Delete ${file}, then read a.txt and b.txt and discard the first one`,
    `删掉 ${file}，然后读取 b.txt 写入 c.txt，最后处理掉原件`,
  ])('preserves every operation for %s', async prompt => {
    signals.mockResolvedValue(POSITIVE);
    const task = await handoff(prompt, `rm ${file}`);
    expect(signals).toHaveBeenCalled();
    expect.soft(delegatedPlanText(task.prompt)).toBe(prompt);
    expect.soft(task.pendingDraftPath).toBeUndefined();
    expect(task.shortName).not.toBe('Delete file');
  });

  it.each([
    [`Delete ${file}`, file, target],
    [`Delete ${file}, then read b.txt`, file, target],
    [`删掉 ${file}，然后把 b.txt 读一遍`, file, target],
    ['Delete "~/Desktop/old notes.txt"', '"$HOME/Desktop/old notes.txt"', '/tmp/intent-home/Desktop/old notes.txt'],
    [`Delete ${file}, then read "old notes.txt" and write three points to result.md`, file, target],
  ])('scopes a resolved removal and retains context for %s', async (prompt, operand, path) => {
    signals.mockResolvedValue(POSITIVE);
    const task = await handoff(prompt, `rm ${operand}`);
    expect(task.pendingDraftPath).toBe(path);
    expect(task.shortName).toBe('Delete file');
    expect(delegatedPlanText(task.prompt)).toBe(`Delete only the file at "${path}". Stop if refused or unsuccessful. Verify that the file is gone.`);
    expect(task.prompt).toContain(`<original_user_request context_only="true">\n${prompt}\n</original_user_request>`);
  });
});

it.each([
  [`Delete ${file}`, `rm ${file} && rm ${file}`],
  [`Delete ${file}`, 'rm ~/Desktop'],
  [`Delete ${file} then read a.txt`, `cat a.txt && rm ${file}`],
  [`Delete ${file} then write results.md`, `rm ${file} && cat results.md`],
])('ordered handoff boundary rejects unmatched command effects for %s with %s', async (prompt, command) => {
  signals.mockResolvedValue(POSITIVE);
  const task = await handoff(prompt, command);
  expect(task.pendingDraftPath).toBeUndefined();
  expect(delegatedPlanText(task.prompt)).toBe(prompt);
});
