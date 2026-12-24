// 无来源会话的定时任务（面板/API 新建）：运行会话的工作目录取任务自带的 metadata.workingDirectory。
// 优先级：常设刷新产物目录 > 任务文件夹 > 来源会话文件夹；都没有则 undefined（不取 UI 焦点会话）。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAILBOX_FORWARD } from '../../../src/shared/constants/mailbox';
import type { CronJobAction, CronJobDefinition } from '../../../src/shared/contract/cron';

const h = vi.hoisted(() => ({
  sessions: {} as Record<string, Record<string, unknown>>,
  focusedId: null as string | null,
  createSession: vi.fn(async (_options: Record<string, unknown>) => ({ id: 'cron-agent-session-1' })),
}));

vi.mock('../../../src/host/services', () => ({
  getSessionManager: () => ({
    getCurrentSessionId: () => h.focusedId,
    createSession: h.createSession,
  }),
}));

// 来源/焦点会话的文件夹只从 sessions 单行读（getOwnedSessionRow），不走 SessionManager.getSession。
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getOwnedSessionRow: (id: string) => {
      const session = h.sessions[id];
      return session ? { isArchived: false, isDeleted: false, memoryMode: 'auto', ...session } : null;
    },
  }),
}));

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({
    getSettings: () => ({ models: { default: '', providers: {} } }),
    getApiKey: () => '',
  }),
}));

import { createCronAgentSession } from '../../../src/host/cron/cronAgentSession';

const action: CronJobAction = { type: 'agent', agentType: 'default', prompt: '总结笔记' };

function definition(metadata?: Record<string, unknown>): CronJobDefinition {
  return {
    id: 'job-1',
    name: '每周笔记',
    scheduleType: 'cron',
    schedule: { type: 'cron', expression: '0 9 * * 1' } as CronJobDefinition['schedule'],
    action,
    runsOn: 'local',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    ...(metadata ? { metadata } : {}),
  };
}

function createdWorkingDirectory(): unknown {
  return (h.createSession.mock.calls[0]?.[0] as { workingDirectory?: unknown }).workingDirectory;
}

describe('createCronAgentSession working folder', () => {
  beforeEach(() => {
    h.createSession.mockClear();
    h.sessions = {};
    h.focusedId = null;
  });

  it('uses metadata.workingDirectory when the task has no source session', async () => {
    await createCronAgentSession(definition({ workingDirectory: '/Users/me/notes' }), action);
    expect(createdWorkingDirectory()).toBe('/Users/me/notes');
  });

  it('leaves the folder unset without a task folder or source session, even if a chat is focused', async () => {
    h.sessions.focus = { id: 'focus', workingDirectory: '/Users/me/focused', modelConfig: {} };
    h.focusedId = 'focus';
    await createCronAgentSession(definition(), action);
    expect(createdWorkingDirectory()).toBeUndefined();
  });

  it('ordinary run without a task folder keeps the source pin', async () => {
    h.sessions.src = { workingDirectory: '/workspace/report', modelConfig: {}, pinnedProjectId: 'project-original' };
    await createCronAgentSession(definition({ sourceSessionId: 'src' }), action);
    expect(h.createSession).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project-original' }));
  });

  it('case a: refresh in a folderless collaboration space stays with the source chat', async () => {
    const workingDirectory = '/Neo/Task_1212_Report';
    h.sessions.src = { workingDirectory, modelConfig: {}, sidebarProjectId: 'space-original' };
    await createCronAgentSession(definition({
      groupingSourceSessionId: 'src', artifactRefresh: { path: `${workingDirectory}/summary.md`, instruction: 'refresh', cadence: 'daily' },
    }), action, 'execution-one');
    expect(h.createSession).toHaveBeenCalledWith(expect.objectContaining({
      origin: expect.objectContaining({ metadata: expect.objectContaining({ sidebarProjectId: 'space-original' }) }),
    }));
    expect(h.createSession.mock.lastCall?.[0]).not.toHaveProperty('projectId');
  });

  it('case c: a task still using the chat folder keeps its persisted project after the project directory changes', async () => {
    h.sessions.src = { workingDirectory: '/workspace/report', modelConfig: {}, sidebarProjectId: 'project-original' };
    await createCronAgentSession(definition({ sourceSessionId: 'src', workingDirectory: '/workspace/report' }), action);
    expect(h.createSession).toHaveBeenCalledWith(expect.objectContaining({
      origin: expect.objectContaining({ metadata: expect.objectContaining({ sidebarProjectId: 'project-original' }) }),
    }));
    expect(h.createSession.mock.lastCall?.[0]).not.toHaveProperty('projectId');
  });

  it.each([
    ['/workspace/report-extra', false],
    ['/workspace/sibling', false],
    ['/workspace/report/../sibling', false],
    ['/workspace/report/out/..//out', true],
    ['/workspace/report/..reports', true],
  ] as const)('compares normalized folders by segment: %s', async (workingDirectory, inherits) => {
    h.sessions.src = { workingDirectory: '/workspace/report', modelConfig: {}, pinnedProjectId: 'original' };
    await createCronAgentSession(definition({ sourceSessionId: 'src', workingDirectory }), action);
    const options = h.createSession.mock.lastCall?.[0];
    expect(options).not.toHaveProperty('projectId');
    if (inherits) expect(options).toHaveProperty('origin.metadata.sidebarProjectId', 'original');
    else expect(options).not.toHaveProperty('origin.metadata.sidebarProjectId');
  });

  it.each(['isArchived', 'isDeleted'] as const)('does not adopt the source project when the chat is %s', async flag => {
    const workingDirectory = '/workspace/report';
    h.sessions.src = { workingDirectory, modelConfig: {}, pinnedProjectId: 'original', [flag]: true };
    await createCronAgentSession(definition({ sourceSessionId: 'src', workingDirectory }), action);
    expect(h.createSession.mock.lastCall?.[0]).not.toHaveProperty('origin.metadata.sidebarProjectId');
  });

  it('ignores a relative task folder', async () => {
    await createCronAgentSession(definition({ workingDirectory: 'notes' }), action);
    expect(createdWorkingDirectory()).toBeUndefined();
  });

  it('falls back to the source session folder when the task has no folder', async () => {
    h.sessions.src = { id: 'src', workingDirectory: '/Users/me/source', modelConfig: {} };
    await createCronAgentSession(definition({ sourceSessionId: 'src' }), action);
    expect(createdWorkingDirectory()).toBe('/Users/me/source');
  });

  it('prefers the task folder over the source session folder', async () => {
    h.sessions.src = { id: 'src', workingDirectory: '/Users/me/source', modelConfig: {} };
    await createCronAgentSession(definition({ sourceSessionId: 'src', workingDirectory: '/Users/me/notes' }), action);
    expect(createdWorkingDirectory()).toBe('/Users/me/notes');
  });

  it('keeps the standing-refresh artifact folder ahead of the task folder', async () => {
    await createCronAgentSession(definition({
      workingDirectory: '/Users/me/notes',
      artifactRefresh: { path: '/Users/me/reports/status.md', instruction: 'refresh', cadence: 'hourly' },
    }), action);
    expect(createdWorkingDirectory()).toBe('/Users/me/reports');
  });
});

describe('createCronAgentSession for a forwarded mail', () => {
  beforeEach(() => {
    h.createSession.mockClear();
    h.sessions = {};
    h.focusedId = null;
  });

  it("uses the folder made for that mail and marks the session as a forwarded mail's (mail_send keeps it on the mailbox)", async () => {
    await createCronAgentSession(definition({ workingDirectory: '/Users/me/notes' }), action, 'exec-1', {
      roleId: 'writer', title: 'Q3 contract', workingDirectory: '/Users/me/Neo/Q3 contract', replyTo: 'me@example.com',
    });
    const created = h.createSession.mock.calls[0]?.[0] as { title?: string; workingDirectory?: string; origin?: { kind: string; metadata?: Record<string, unknown> } };
    expect(created).toMatchObject({ title: 'Q3 contract', workingDirectory: '/Users/me/Neo/Q3 contract' });
    expect(created.origin).toMatchObject({ kind: 'cron', id: 'job-1', metadata: { [MAILBOX_FORWARD.JOB_METADATA_KEY]: true, roleId: 'writer' } });

    h.createSession.mockClear();
    await createCronAgentSession(definition(), action);
    const plain = h.createSession.mock.calls[0]?.[0] as { origin?: { metadata?: Record<string, unknown> } };
    expect(plain.origin?.metadata).not.toHaveProperty(MAILBOX_FORWARD.JOB_METADATA_KEY);
  });
});
