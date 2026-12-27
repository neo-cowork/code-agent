import { EventEmitter } from 'node:events';
import { delegatedPlanText } from '../../../../src/host/services/commandCenter/delegationGuidance';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
])('does not shorten the file named in %s to the one in the command', async (prompt, command) => {
  signals.mockResolvedValue({ deleteMarked: true, deleteOther: false });
  expect((await handoff(prompt, command)).pendingDraftPath).toBeUndefined();
  expect(signals).not.toHaveBeenCalled();
});
