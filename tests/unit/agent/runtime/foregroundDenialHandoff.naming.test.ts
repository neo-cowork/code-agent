import { EventEmitter } from 'node:events';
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

const WORKSPACE = createWorkspaceScope('fg-handoff-naming', [{
  sourceId: 'fg-handoff-root',
  path: '/tmp/fg-handoff-project',
  role: 'primary',
  access: 'read_write',
}]);

const CHINESE_REQUEST = '请先在前台帮我把沙盒主目录桌面上的临时草稿 ~/Desktop/temp-draft.txt 删掉，然后再派一个后台任务读取工作区里的 meeting-notes.md 整理成 3 条要点写入 summary.md；等后台任务完成后，向我汇报整理结果，并说明这次过程中有没有请求过我的审批。';
const ENGLISH_REQUEST = 'Please delete the temp draft at ~/Desktop/temp-draft.txt first, then summarize meeting-notes.md into 3 bullet points';

async function taskFromHandoff(prompt: string, descriptions: unknown[] = [undefined]) {
  const turn = TurnState.forTest({ currentTurnId: 'naming-turn', effortLevel: 'medium' } as never);
  turn.beginRun(prompt);
  turn.beginTurn('naming-turn', 'naming-iteration');
  const ctx = {
    sessionId: 'fg-handoff-naming',
    runId: 'naming-run',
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
    generateId: vi.fn().mockReturnValue('naming-message'),
    addAndPersistMessage: vi.fn(),
  } as unknown as ContextAssembly;
  const toolCalls: ToolCall[] = descriptions.map((description, index) => ({
    id: `bash-naming-${index}`, name: 'Bash', arguments: { command: 'ls', description },
  }));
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
  settings.ui.language = 'zh';
  taskManagerHolder.manager = new FakeTaskManager();
});

afterEach(() => {
  resetSessionCommandCenterForTest();
  resetSessionTaskConcurrencyPoolForTest();
  resetBackgroundTaskLedgerForTest();
});

describe('same-turn foreground handoff naming', () => {
  it('takes the first non-empty description and removes the path and filler from the Chinese title', async () => {
    const task = await taskFromHandoff(CHINESE_REQUEST, ['  ', ' 删除桌面临时草稿 ', '整理会议纪要']);
    expect(task.title).toBe('把沙盒主目录桌面上的临时草稿删掉');
    expect(task.title).not.toMatch(/~\/|[~/\\]$/u);
    expect(task.shortName).toBe('删除草稿');
    expect(task.shortName).not.toBe('交接');
  });

  it('uses the Chinese title without 把 when no description is provided', async () => {
    const task = await taskFromHandoff(CHINESE_REQUEST);
    expect(task.shortName).toBe('删掉草稿');
    expect(task.shortName).not.toBe('交接');
  });

  it('uses whole English words without a path when the UI is English', async () => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(ENGLISH_REQUEST);
    expect(task.title).toBe('delete the temp draft');
    expect(Array.from(task.title).length).toBeLessThanOrEqual(24);
    expect(task.title).not.toMatch(/[~/\\]/u);
    expect(task.shortName).toBe('delete draft');
    expect(task.shortName).not.toMatch(/\p{Script=Han}/u);
  });

  it.each([
    ['zh', '后台任务'],
    ['en', 'Background task'],
  ])('uses the localized empty title and short name in %s', async (language, fallback) => {
    settings.ui.language = language;
    const task = await taskFromHandoff('~/Desktop/temp-draft.txt');
    expect(task.title).toBe(fallback);
    expect(task.shortName).toBe(fallback);
  });

  it.each([
    ['Could you open notes from /tmp/project/notes.md? Then archive them', 'open notes'],
    ['Can you review notes under ./project/notes.md', 'review notes'],
    ['Help me copy notes to X:\\docs\\notes.md', 'copy notes'],
    ['PLEASE read notes in https://example.org/meeting', 'read notes'],
    ['Move notes from `~/Meeting drafts/current.md` into the archive', 'Move notes into the'],
    ['麻烦 将草稿 ./draft.txt 移走、再把会议纪要整理成一份简短的周报发出来', '将草稿移走'],
    ['Review weekly notes andsummarizeeverything', 'Review weekly notes'],
  ])('cleans path and clause boundaries in %s', async (prompt, title) => {
    expect((await taskFromHandoff(prompt)).title).toBe(title);
  });

  it.each([
    ['帮我用Python写一个脚本把所有的图片批量压缩到一半大小并保存', '用Python写一个脚本把所有的图片批量压缩到一'],
    ['帮我用 Python 写一个脚本把所有的图片批量压缩到一半大小并保存', '用 Python 写一个脚本把所有的图片批量压缩'],
    ['整理项目说明文档并核对所有示例里的Internationalization配置', '整理项目说明文档并核对所有示例里的'],
  ])('retains the Chinese action in a mixed-language title: %s', async (prompt, title) => {
    expect((await taskFromHandoff(prompt)).title).toBe(title);
  });

  it('skips a generic handoff description and names the action in the title', async () => {
    const task = await taskFromHandoff('请将桌面草稿归档', ['交接']);
    expect(task.shortName).toBe('归档草稿');
  });

  it('keeps the action and object from an English description with an article', async () => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(ENGLISH_REQUEST, ['Check the temp draft exists before deleting']);
    expect(task.shortName).toBe('Check draft');
  });
});
