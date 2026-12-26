import { mkdtempSync, rmSync, unlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTask, getTask, clearTasks } from '../../../../src/host/services/planning/taskStore';
import { delegatedPlanText } from '../../../../src/host/services/commandCenter/delegationGuidance';
import { hasApprovedRmSettlementTargets, recordApprovedRmSettlementTargets } from '../../../../src/host/session/approvedRmSettlementTargets';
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
import { getBackgroundTaskLedger, resetBackgroundTaskLedgerForTest } from '../../../../src/host/task/backgroundTaskLedger';
import { getToolLedgerSink, setToolLedgerSink } from '../../../../src/host/tools/toolLedgerSink';
import { languages } from '../../../../src/renderer/i18n';
import { backgroundTaskLabels } from '../../../../src/renderer/utils/agentRoleLabel';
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

async function taskFromHandoff(
  prompt: string,
  descriptions: unknown[] = [undefined],
  command = 'ls',
  turnId = 'naming-turn',
  skillInvocation?: { skillName: string; matchedText: string; matchKind?: 'slash' | 'inline-slash' },
) {
  const turn = TurnState.forTest({ currentTurnId: turnId, effortLevel: 'medium' } as never);
  turn.beginRun(prompt);
  turn.beginTurn(turnId, 'naming-iteration');
  if (skillInvocation) {
    turn.activateSkill({
      skillName: skillInvocation.skillName,
      matchedText: skillInvocation.matchedText,
      matchKind: skillInvocation.matchKind ?? (prompt.startsWith(skillInvocation.matchedText) ? 'slash' : 'inline-slash'),
      source: 'builtin',
      basePath: `skills/${skillInvocation.skillName}`,
      aliases: [],
      confidence: 1,
    });
  } else if (prompt.includes('/ppt')) {
    turn.activateSkill({
      skillName: 'ppt', matchedText: '/ppt', matchKind: prompt.startsWith('/ppt') ? 'slash' : 'inline-slash',
      source: 'builtin', basePath: 'skills/ppt', aliases: [], confidence: 1,
    });
  }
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
    id: `bash-naming-${index}`, name: 'Bash', arguments: { command, description },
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
  if (turnId !== 'naming-turn') {
    return tasks.find(task => (task.pendingDraftPath && prompt.includes(task.pendingDraftPath)) || task.parentTurnId === turnId)!;
  }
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

function displayWidth(title: string): number {
  return Array.from(title, char => /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\uFF01-\uFF60\p{sc=Hangul}]/u.test(char) ? 2 : 1)
    .reduce<number>((sum, width) => sum + width, 0);
}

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
    expect(displayWidth(task.title)).toBeLessThanOrEqual(48);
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
    ['Move notes from `~/Meeting drafts/current.md` into the archive', 'Move notes into the archive'],
    ['What time is it on the server? Use Bash to save it into server-time.txt in the workspace, then convert it to London and New York time for me.', 'What time is it on the server'],
    ['Review all pending project documents in THE archive before Friday', 'Review all pending project documents'],
    ['整理' + 'Ａ'.repeat(22) + '文件', '整理' + 'Ａ'.repeat(22)],
    ['Check which account to sign in', 'Check which account to sign in'],
    ['Review weekly notes andsummarizeeverythingbeforefriday', 'Review weekly notes'],
    ['麻烦 将草稿 ./draft.txt 移走、再把会议纪要整理成一份简短的周报发出来', '将草稿移走'],
    ['Review weekly notes andsummarizeeverything', 'Review weekly notes andsummarizeeverything'],
  ])('cleans path and clause boundaries in %s', async (prompt, title) => {
    const task = await taskFromHandoff(prompt);
    expect(task.title).toBe(title);
    expect(displayWidth(task.title)).toBeLessThanOrEqual(48);
  });

  it.each([
    ['帮我用Python写一个脚本把所有的图片批量压缩到一半大小并保存', '用Python写一个脚本把所有的图片批量压缩到一半大小'],
    ['帮我用 Python 写一个脚本把所有的图片批量压缩到一半大小并保存', '用 Python 写一个脚本把所有的图片批量压缩到一半大'],
    ['整理项目说明文档并核对所有示例里的Internationalization配置', '整理项目说明文档并核对所有示例里的'],
  ])('retains the Chinese action in a mixed-language title: %s', async (prompt, title) => {
    const task = await taskFromHandoff(prompt);
    expect(task.title).toBe(title);
    expect(displayWidth(task.title)).toBeLessThanOrEqual(48);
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

describe('draft deletion through foreground denial and delegate admission', () => {
  let dir: string;
  let target: string;
  let request: string;
  beforeEach(() => {
    vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1');
    dir = mkdtempSync(join(tmpdir(), 'draft-'));
    target = join(dir, 'temp-draft.txt');
    writeFileSync(target, 'draft');
    request = `请先在前台用 Bash 删除临时草稿 \`${target}\`，然后整理 meeting-notes.md，把三条要点写入 summary.md。`;
  });
  afterEach(() => {
    clearTasks('fg-handoff-naming');
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  function finish(id: string, summary?: string) {
    (taskManagerHolder.manager as FakeTaskManager).emit('task_completed', {
      type: 'task_completed', sessionId: 'fg-handoff-naming',
      data: {
        taskId: id, conclusion: '已删除草稿。',
        artifacts: summary ? [{ path: summary, label: 'summary.md', kind: 'file' }] : [],
      },
    });
  }

  it('scopes a probe-first draft deletion handoff', async () => {
    const task = await taskFromHandoff(request, ['Check file'], `ls -la "${target}"`);
    expect.soft(task.shortName).toBe('删除草稿');
    expect.soft(task.title).toBe('删除 temp-draft.txt');
    expect(task.prompt).toContain(request);
    expect(delegatedPlanText(task.prompt)).toContain(target);
    expect(delegatedPlanText(task.prompt)).not.toMatch(/meeting-notes|summary/);
    expect(task.pendingDraftPath).toBe(target);
    expect(hasApprovedRmSettlementTargets(task.sessionId, task.id)).toBe(false);
  });

  it('rejects a summary-only child and its success claim while the draft survives', async () => {
    const task = await taskFromHandoff(request, ['Check file'], `test -f "${target}"`);
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, 'notes');
    finish(task.id, summary);
    expect(getSessionCommandCenter().list(task.sessionId)[0]).toMatchObject({ status: 'failed', leftoverPaths: [target] });
    expect(readFileSync(target, 'utf8')).toBe('draft');
  });

  it('does not approve a denied delete or count it as completed', async () => {
    const task = await taskFromHandoff(request, ['Check file'], `rm -v "${target}"`);
    expect(hasApprovedRmSettlementTargets(task.sessionId, task.id)).toBe(false);
    (taskManagerHolder.manager as FakeTaskManager).emit('task_cancelled', {
      type: 'task_cancelled', sessionId: task.sessionId, data: { taskId: task.id, detail: 'User declined' },
    });
    expect(getSessionCommandCenter().list(task.sessionId)[0]).toMatchObject({ status: 'failed', leftoverPaths: [target] });
  });

  it('completes an approved successful delete with English naming', async () => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(request, ['检查文件'], `rm "${target}"`);
    expect(task.shortName).toBe('Delete draft');
    expect(task.title).toBe('Delete temp-draft.txt');
    recordApprovedRmSettlementTargets(task.sessionId, task.id, [target]);
    unlinkSync(target);
    finish(task.id);
    expect(getSessionCommandCenter().list(task.sessionId)[0]).toMatchObject({ status: 'completed', deletedTargetBasenames: ['temp-draft.txt'] });
  });

  it('preserves an independent task error before a delete attempt', async () => {
    const task = await taskFromHandoff(request, ['Check file'], `ls "${target}"`);
    (taskManagerHolder.manager as FakeTaskManager).emit('task_error', {
      type: 'task_error', sessionId: task.sessionId, data: { taskId: task.id, error: 'Provider unavailable' },
    });
    const failed = getSessionCommandCenter().list(task.sessionId)[0];
    expect(failed.status).toBe('failed');
    expect(failed.detail).toContain('Provider unavailable');
    expect(failed.leftoverPaths).toBeUndefined();
  });

  it('does not claim an unrelated planning row with the same generic draft title', async () => {
    const sessionId = 'fg-handoff-naming';
    const planning = createTask(sessionId, { subject: '删除草稿', description: '另一份草稿', activeForm: '删除草稿' });
    const long = join(dir, 'very-long-temporary-draft-filename.txt');
    writeFileSync(long, 'draft');
    const task = await taskFromHandoff(request.replace(target, long), ['Check file'], `ls "${long}"`);
    expect(task.title).toBe(planning.subject);
    expect(getTask(sessionId, planning.id)?.metadata.sessionWorkTaskId).toBeUndefined();
    finish(task.id);
    expect(getTask(sessionId, planning.id)?.status).toBe(planning.status);
  });

  it('keeps ordinary handoff for conflicting targets', async () => {
    const task = await taskFromHandoff(request, ['Check file'], 'ls /tmp/other.txt');
    expect(task.pendingDraftPath).toBeUndefined();
    expect(delegatedPlanText(task.prompt)).toBe(request);
  });

  it('binds the objective before queue release and reuses only the same target', async () => {
    const center = getSessionCommandCenter();
    const sessionId = 'fg-handoff-naming';
    for (const key of ['one', 'two']) {
      await center.spawn({ sessionId, workspaceScope: WORKSPACE, title: key, shortName: key, prompt: key, laneKey: key, submissionKey: key });
    }
    const queued = await taskFromHandoff(request, ['Check file'], `ls ${target}`, 'queued');
    expect(queued.status).toBe('queued');
    const again = await taskFromHandoff(request, ['Check file'], `ls ${target}`, 'again');
    expect(again.id).toBe(queued.id);
    const other = join(dir, 'other', 'temp-draft.txt');
    const sibling = await taskFromHandoff(request.replace(target, other), ['Check file'], `ls ${other}`, 'other');
    expect(sibling.id).not.toBe(queued.id);
    expect(center.list(sessionId)).toHaveLength(4);
    finish(center.list(sessionId)[0].id);
    await vi.waitFor(() => expect(center.list(sessionId).find(t => t.id === queued.id)?.status).toBe('running'));
    finish(queued.id);
    expect(center.list(sessionId).find(t => t.id === queued.id)).toMatchObject({ status: 'failed', leftoverPaths: [target] });
  });
});

describe('slash skill handoff titles', () => {
  it.each([
    ['en', 'Turn these notes into a slide pack', 'Create a slide pack', 'slide pack'],
    ['en', 'Convert the attached meeting notes into a briefing pack', 'Create a briefing pack', 'briefing pack'],
    ['en', 'Change the attached meeting notes to a briefing pack', 'Presentation task', 'Presentation'],
    ['en', 'Change notes to a pack', 'Change notes to a pack', 'pack'],
    ['en', 'Transform notes into a comprehensive briefing collection', 'Presentation task', 'Presentation'],
    ['zh', 'Transform notes into a comprehensive briefing collection', '演示文稿任务', '演示文稿'],
    ['en', 'Make changes to the deck', 'Make changes to the deck', 'deck'],
    ['en', 'Make notes into 3 kits', 'Create 3 kits', '3 kits'],
  ])('preserves the conversion target in %s for %s', async (language, request, title, shortName) => {
    settings.ui.language = language;
    const task = await taskFromHandoff(`/ppt ${request}`);
    expect({ title: task.title, shortName: task.shortName }).toEqual({ title, shortName });
  });

  it.each([
    ['Change the chart to match the report', 'Change the chart', 'Change chart'],
    ['Change the title to Q3 report', 'Change the title', 'Change title'],
    ['Turn it into a slide show for investors', 'Create a slide show', 'Create slideshow'],
    ['Turn it into an unfamiliar format for investors', 'Presentation task', 'Presentation'],
    ['Change it to a darker shade of blue', 'Presentation task', 'Presentation'],
    ['Change the attached meeting notes to a PowerPoint', 'Create a PowerPoint', 'Create PowerPoint'],
    ['Turn the attached meeting notes into a PowerPoint', 'Create a PowerPoint', 'Create PowerPoint'],
    ['Convert the attached meeting notes to a PowerPoint', 'Create a PowerPoint', 'Create PowerPoint'],
    ['Convert the attached meeting notes into a PowerPoint', 'Create a PowerPoint', 'Create PowerPoint'],
    ['Transform the attached meeting notes into a PowerPoint', 'Create a PowerPoint', 'Create PowerPoint'],
    ['Make the attached meeting notes into a presentation', 'Create a presentation', 'Create presentation'],
    ['Change the attached meeting notes to a slide deck', 'Create a slide deck', 'Create deck'],
    ['Change the attached meeting notes to a 5-slide presentation', 'Create a presentation', 'Create presentation'],
    ['Change the attached meeting notes to a 5-slide presentation on AI', 'Create a presentation', 'Create presentation'],
    ['Change the attached meeting notes to a 5-slide presentation about AI', 'Create a presentation', 'Create presentation'],
    ['Change the attached meeting notes to PPT', 'Create PPT', 'Create PPT'],
    ['Change the attached meeting notes to slides', 'Create slides', 'Create slides'],
    ['Change the attached meeting notes to a deck', 'Create a deck', 'Create deck'],
    ['Change all headings to blue', 'Change all headings', 'Change headings'],
    ['Change the title font to Arial', 'Change the title font', 'Change font'],
    ['Change all headings to title case', 'Change all headings', 'Change headings'],
    ['Change the font size to 18pt', 'Change the font size', 'Change size'],
    ['Change all headings to blue in the presentation', 'Change all headings', 'Change headings'],
    ['Create a presentation from 会议纪要.md', 'Create a presentation', 'Create presentation'],
    ['Review the attached and recently revised meeting materials', 'Presentation task', 'Presentation'],
    ['Review the attached meeting notes carefully before deciding what to do', 'Presentation task', 'Presentation'],
    ['Could we revisit those unusually detailed quarterly planning materials together', 'Presentation task', 'Presentation'],
  ])('names /ppt %s as %s and %s', async (request, title, shortName) => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(`/ppt ${request}`);
    expect(task.title).toBe(title);
    expect(task.shortName).toBe(shortName);
    for (const name of [task.title, task.shortName]) {
      expect(Array.from(name).length).toBeLessThanOrEqual(24);
      expect(name).not.toMatch(/\b(?:a|an|the|to|of|with|for|on|about|from|into|and|this|that|those|all|attached|meeting|5-slide)$/i);
    }
  });

  it('localizes a neutral presentation name in the Chinese interface', async () => {
    const task = await taskFromHandoff('/ppt Turn it into an unfamiliar format for investors');
    expect(task.title).toBe('演示文稿任务');
    expect(task.shortName).toBe('演示文稿');
  });

  it('keeps a short topic in the title but names the deliverable in the panel', async () => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff('/ppt Create a deck about AI');
    expect(task.title).toBe('Create a deck about AI');
    expect(task.shortName).toBe('Create deck');
  });

  it.each([
    ['/ppt Turn the attached meeting notes into a PowerPoint', 'a PowerPoint', 'PowerPoint'],
    ['/ppt Convert the attached meeting notes to a storyboard about AI', 'a storyboard', 'storyboard'],
    ['/ppt Transform the meeting notes into handouts', 'handouts', 'handouts'],
  ])('names the conversion by its target in %s', async (prompt, target, noun) => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(prompt);
    expect(task.title).toBe(`Create ${target}`);
    expect(task.shortName).toBe(`Create ${noun}`);
  });

  it.each([
    ['Turn the attached meeting notes into a PowerPoint and use a blue theme', 'Create a PowerPoint', 'Create PowerPoint'],
    ['Turn notes into a sales and marketing PowerPoint', 'Create a PowerPoint', 'Create PowerPoint'],
    ['Create a deck summarizing the quarterly results', 'Create a deck', 'Create deck'],
    ['Create a presentation that explains our roadmap', 'Create a presentation', 'Create presentation'],
    ['Change all headings to a larger font size', 'Change all headings', 'Change headings'],
    ['Change all headings to a lighter shade of blue', 'Change all headings', 'Change headings'],
    ['Change the title font to a darker blue', 'Change the title font', 'Change font'],
    ['Convert all the headings to uppercase', 'Convert all the headings', 'Convert headings'],
  ])('keeps action and object for %s', async (request, title, shortName) => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(`/ppt ${request}`);
    expect(task.title).toBe(title);
    expect(task.shortName).toBe(shortName);
  });

  it('keeps the edit action when the conversion target is a color', async () => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff('/ppt Change all headings to blue');
    expect(task.title).toBe('Change all headings');
    expect(task.shortName).toBe('Change headings');
  });

  it('keeps the output before a source filename in an inline-slash handoff', async () => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(
      'Use the /ppt skill (corporate style, just do it directly): Create a presentation from 会议纪要.md. Before drafting, check the exact source line count with `wc -l 会议纪要.md` in the foreground. For now, do just that check and show me the count.',
    );
    expect(task.title).toBe('Create a presentation');
    expect(task.shortName).toBe('Create presentation');
  });

  it('names the skill deliverable even when the blocked call describes an intermediate step', async () => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(
      'Use the /ppt skill: Turn these notes into a concise, professional presentation.',
      ['Inspect existing PPTX slide count and folder contents'],
    );
    expect(task.title).toBe('Create a presentation');
    expect(task.shortName).toBe('Create presentation');
  });

  it.each([
    ['en', 'Use the /ppt skill (corporate style, just do it directly): read notes-a.md and turn it into a 5-slide deck.', 'Create a 5-slide deck'],
    ['en', 'Use the /ppt skill (corporate style, just do it directly): read 会议纪要.md and turn it into a 5-slide deck.', 'Create a 5-slide deck'],
    ['en', 'Use the /ppt skill (corporate style, just do it directly): read 会议纪要.md and turn it into a 5-slide presentation.', 'Create a presentation'],
    ['en', 'Use the /ppt skill (corporate style, just do it directly): read 会议纪要.md and turn it into a 5-slide corporate deck.', 'Create a corporate deck'],
    ['en', '/ppt Turn these notes into a concise, professional presentation', 'Create a presentation'],
    ['en', '/ppt Turn 会议纪要.md into a concise, professional presentation, keep it short.', 'Create a presentation'],
    ['en', '/ppt Turn notes into a deck, add speaker notes.', 'Create a deck'],
    ['en', '/ppt Turn notes into a deck and keep it short', 'Create a deck'],
    ['en', '/ppt Turn 会议纪要.md into a 5-slide presentation and keep it short.', 'Create a presentation'],
    ['en', '/ppt Turn notes into a sales and marketing deck and add speaker notes', 'Create a marketing deck'],
    ['en', '/ppt Turn these notes into a 5-slide presentation on AI', 'Create a presentation'],
    ['en', '/ppt Turn these notes into a 5-slide presentation about AI', 'Create a presentation'],
    ['en', 'Use the /ppt skill: Create a presentation about quarterly sales', 'Create a presentation'],
    ['en', '/ppt Turn these notes into a 5-slide presentation', 'Create a presentation'],
    ['en', '/ppt Turn 会议纪要.md into a 5-slide presentation.', 'Create a presentation'],
    ['en', '/ppt Convert the meeting notes to a 5-slide deck', 'Create a 5-slide deck'],
    ['en', 'Use the /ppt skill: transform these notes into a corporate presentation', 'Create a presentation'],
    ['en', '/ppt Create a 5-slide presentation', 'Create a presentation'],
    ['en', 'Use the /ppt skill: read notes.md and turn it into a sales and marketing deck.', 'Create a marketing deck'],
    ['zh', '请使用 /ppt 技能（企业风格，不需要向我确认，直接做就好）：读取会议纪要.md，制作五页演示文稿。', '读取会议纪要.md，制作五页演示文稿'],
    ['en', 'Use the /ppt skill (corporate style, just do it directly): read notes-a.md and summarize the findings.', 'read notes-a.md'],
    ['en', '/ppt Summarize notes with the weekly numbers', 'Summarize notes'],
    ['zh', '用/ppt技能（商务风（简洁））整理周报', '整理周报'],
  ])('FB-4856 %s %s', async (language, prompt, title) => {
    settings.ui.language = language;
    const task = await taskFromHandoff(prompt);
    expect(task.title).not.toMatch(/[()（）]|^Use the skill|\b(and|the|to|of|with|for)$/iu);
    expect(task.title).toBe(title);
    expect(Array.from(task.title).length).toBeLessThanOrEqual(24);
    if (title.startsWith('Create ')) expect(task.shortName).toBe(`Create ${title.split(' ').at(-1)}`);
    expect(task.shortName).not.toMatch(/^(交接|handoff|Background task|后台任务)$/i);
  });

  it.each([
    ['Create a deck and make it easy to read', 'Create a deck', 'Create deck'],
    ['Turn this introduction to AI into a deck', 'Create a deck', 'Create deck'],
    ['Create a deck out of the quarterly report', 'Create a deck', 'Create deck'],
    ['Create a 5-slide deck out of the quarterly report', 'Create a 5-slide deck', 'Create deck'],
    ['Make a deck and change all headings to blue', 'Make a deck', 'Make deck'],
    ['Make a deck out of the quarterly report', 'Make a deck', 'Make deck'],
    ['Make the quarterly report into a deck', 'Create a deck', 'Create deck'],
    ['Convert this introduction to AI to a deck', 'Create a deck', 'Create deck'],
    ['Convert the notes to a deck to share with leadership', 'Create a deck', 'Create deck'],
    ['Create a brief corporate deck from the quarterly report', 'Create a corporate deck', 'Create deck'],
    ['Create a deck based on the quarterly report', 'Create a deck', 'Create deck'],
    ['Read notes-a.md and make it easy to read', 'Read notes-a.md', 'Read notes'],
    ['Make a deck and put the numbers into a table', 'Make a deck', 'Make deck'],
    ['Turn this introduction to AI into a briefing pack', 'Create a briefing pack', 'briefing pack'],
    ['Create a briefing pack and change the headings to blue', 'Presentation task', 'Presentation'],
  ])('separates primary target and modifiers for /ppt %s', async (request, title, shortName) => {
    settings.ui.language = 'en';
    const task = await taskFromHandoff(`/ppt ${request}`);
    expect({ title: task.title, shortName: task.shortName }).toEqual({ title, shortName });
    expect(Array.from(task.title).length).toBeLessThanOrEqual(24);
  });

  it.each([
    ['/ppt 把会议纪要.md做成5页PPT，商务风格', '把会议纪要.md做成5页PPT，商务风格', '演示文稿'],
    ['/ppt 把会议纪要做成5页PPT', '把会议纪要做成5页PPT', '演示文稿'],
    ['/ppt 根据会议纪要.md生成5页幻灯片', '根据会议纪要.md生成5页幻灯片', '演示文稿'],
    ['/ppt 帮我根据这份季度销售数据做一个面向管理层的汇报演示文稿', '演示文稿任务', '演示文稿'],
    ['/ppt 将产品方案转成6页演示文稿', '将产品方案转成6页演示文稿', '演示文稿'],
    ['/ppt 把季度复盘整理成一份汇报PPT', '把季度复盘整理成一份汇报PPT', '演示文稿'],
    ['/ppt 基于客户访谈记录做一份PPT', '基于客户访谈记录做一份PPT', '演示文稿'],
    ['/ppt 用销售汇总表制作8页幻灯片', '用销售汇总表制作8页幻灯片', '演示文稿'],
    ['/ppt 做一份季度销售汇报PPT', '做一份季度销售汇报PPT', '演示文稿'],
    ['/ppt 写一份产品发布演示文稿', '写一份产品发布演示文稿', '演示文稿'],
    ['请使用 /ppt 技能（商务风格）：将这份季度经营分析整理成汇报演示文稿', '将这份季度经营分析整理成汇报演示文稿', '演示文稿'],
    ['请用 /ppt 技能（商务风格）：根据这份覆盖全年的季度经营分析与竞品调研材料做一份演示文稿', '演示文稿任务', '演示文稿'],
    ['/ppt Q3销售数据整理成5页PPT', 'Q3销售数据整理成5页PPT', '演示文稿'],
  ])('uses invocation-based Chinese naming for %s', async (prompt, title, shortName) => {
    settings.ui.language = 'zh';
    const ledgerEvents: Array<{ toolName: string; params: Record<string, unknown> }> = [];
    const previousSink = getToolLedgerSink();
    setToolLedgerSink({
      appendPermissionDecision: () => {},
      appendToolExecutionBegin: (input) => {
        ledgerEvents.push({ toolName: input.toolName, params: input.params ?? {} });
      },
      appendToolExecutionComplete: () => {},
    });
    try {
      const task = await taskFromHandoff(prompt);
      expect({ title: task.title, shortName: task.shortName }).toEqual({ title, shortName });
      expect(Array.from(task.title).length).toBeLessThanOrEqual(24);
      expect(displayWidth(task.title)).toBeLessThanOrEqual(48);
      expect(Array.from(task.shortName).length).toBeLessThanOrEqual(4);

      const delegateRow = ledgerEvents.find((event) => event.toolName === 'delegate_task');
      expect(delegateRow).toBeDefined();
      expect(delegateRow!.params.lane_key).toMatch(/^fg-handoff:/);
      expect({ title: delegateRow!.params.title, short_name: delegateRow!.params.short_name }).toEqual({
        title,
        short_name: shortName,
      });

      const projected = getBackgroundTaskLedger().listTasks({ sessionId: task.sessionId });
      expect(projected).toHaveLength(1);
      expect(projected[0]?.title).toBe(title);
      expect(projected[0]?.metadata?.shortName).toBe(shortName);
      expect(backgroundTaskLabels(projected, languages.zh).get(task.id)).toBe(title);
    } finally {
      setToolLedgerSink(previousSink);
    }
  });

  it('uses the resolved skill identity across aliases, skills, and same-shortName turns', async () => {
    settings.ui.language = 'zh';
    const aliased = await taskFromHandoff(
      '/slides 把会议纪要做成5页PPT',
      [undefined],
      'ls',
      'turn-slides',
      { skillName: 'ppt', matchedText: '/slides', matchKind: 'slash' },
    );
    expect({ title: aliased.title, shortName: aliased.shortName }).toEqual({
      title: '把会议纪要做成5页PPT',
      shortName: '演示文稿',
    });

    const siblingPpt = await taskFromHandoff(
      '/ppt 根据会议纪要.md生成5页幻灯片',
      [undefined],
      'ls',
      'turn-ppt-2',
      { skillName: 'ppt', matchedText: '/ppt', matchKind: 'slash' },
    );
    expect({ title: siblingPpt.title, shortName: siblingPpt.shortName }).toEqual({
      title: '根据会议纪要.md生成5页幻灯片',
      shortName: '演示文稿',
    });
    expect(siblingPpt.id).not.toBe(aliased.id);
    expect(siblingPpt.laneKey).not.toBe(aliased.laneKey);

    const docxTask = await taskFromHandoff(
      '/docx 把会议纪要做成正式报告',
      [undefined],
      'ls',
      'turn-docx',
      { skillName: 'docx', matchedText: '/docx', matchKind: 'slash' },
    );
    expect({ title: docxTask.title, shortName: docxTask.shortName }).toEqual({
      title: '把会议纪要做成正式报告',
      shortName: '文档',
    });
  });
});
