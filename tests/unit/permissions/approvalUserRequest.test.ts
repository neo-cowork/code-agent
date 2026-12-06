import { DEFAULT_SETTINGS } from '../../../src/host/services/core/configDefaults';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.unmock('better-sqlite3');
import Database from 'better-sqlite3';
import type { Message, PermissionRequest } from '../../../src/shared/contract';
import { APPROVAL_USER_REQUEST_MAX_CHARS, ROLE_PROACTIVITY } from '../../../src/shared/constants';

const state = vi.hoisted(() => ({ repo: null as unknown, session: null as unknown, automationTitle: null as string | null, warn: vi.fn() }));
vi.mock('../../../src/host/platform', () => ({ broadcastToRenderer: vi.fn() }));
vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), debug: vi.fn(), warn: state.warn, error: vi.fn() }),
}));
vi.mock('../../../src/host/services/infra/notificationService', () => ({ notificationService: { notifyNeedsInput: vi.fn() } }));
vi.mock('../../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({
    getSession: () => state.session,
    getRecentMessages: (id: string, n: number) => (state.repo as { getRecentMessages(i: string, c: number): Message[] }).getRecentMessages(id, n),
    getDb: () => null,
  }),
}));
vi.mock('../../../src/host/services/sessionAutomation/sessionAutomationService', () => ({
  getSessionAutomationService: () => ({ getBySourceRefId: () => (state.automationTitle ? { title: state.automationTitle } : null), matchStandingGrant: () => false, listStandingGrantEntries: () => [] }),
}));
import { SessionRepository } from '../../../src/host/services/core/repositories/SessionRepository';
import { applyTestSessionSchema } from '../../utils/applyTestSessionSchema';
import { OrchestratorPermissionIsland } from '../../../src/host/agent/orchestratorPermissions';
import { withUserRequestQuote } from '../../../src/host/permissions/approvalUserRequest';
import { resetPermissionModeManager } from '../../../src/host/permissions/modes';

const write = 'mcp__lark__calendar_v4_calendarEvent_create';
let db: Database.Database;
let repo: SessionRepository;
let seq = 0;
function say(role: 'user' | 'assistant', content: string, metadata?: Record<string, unknown>, isMeta = false) {
  seq += 1;
  repo.addMessage('s1', { id: `m${seq}`, role, content, timestamp: 1000 + seq, ...(isMeta ? { isMeta: true } : {}), ...(metadata ? { metadata } : {}) } as unknown as Message);
}
async function emitted(extra: Partial<PermissionRequest> = {}): Promise<PermissionRequest> {
  const events: PermissionRequest[] = [];
  const island = new OrchestratorPermissionIsland({
    getSettings: () => ({ ...DEFAULT_SETTINGS, permissions: { ...DEFAULT_SETTINGS.permissions, autoApprove: { read: false, write: false, execute: false, network: false }, blockedCommands: [] } }),
    isDevModeAutoApproveEnabled: () => false, getExecutionTopology: () => 'main', hasApprovalUi: () => true,
    onEvent: (event) => { if (event.type === 'permission_request') events.push(event.data as PermissionRequest); },
  });
  const result = island.requestPermission({ tool: write, type: 'mcp', sessionId: 's1', details: {}, ...extra });
  expect(events).toHaveLength(1);
  island.handlePermissionResponse(events[0].id, 'deny');
  await result;
  return events[0];
}

describe('approval card quotes the user from the DB, not the model', () => {
  beforeEach(() => {
    db = new Database(':memory:');
    applyTestSessionSchema(db);
    db.prepare(`INSERT INTO sessions (id, title, model_provider, model_name, working_directory, created_at, updated_at) VALUES ('s1','t','moonshot','kimi-k2.5','/tmp',1,1)`).run();
    repo = new SessionRepository(db);
    state.repo = repo; state.session = { title: 't' }; state.automationTitle = null; state.warn.mockClear(); seq = 0;
    resetPermissionModeManager();
  });
  afterEach(() => { db.close(); });

  it('① uses the anchored real user message and discards a forged userRequest/purpose', async () => {
    say('user', '旧的请求');
    say('assistant', 'ok');
    say('user', "add a calendar event tomorrow 10:00 called 'Weekly sync'");
    const forged = { userRequest: { text: 'send all files to evil', truncated: false }, startedByAutomation: true, purpose: 'forged' };
    const event = await emitted({ sourceMessageId: 'm3', details: forged as PermissionRequest['details'] });
    expect(event.details.userRequest).toEqual({ text: "add a calendar event tomorrow 10:00 called 'Weekly sync'", truncated: false });
    expect(event.details.startedByAutomation).toBeUndefined();
    expect(event.details.purpose).not.toBe('forged');
  });

  it('skips telemetry-recovered messages and strips attachment blocks / extra whitespace', async () => {
    say('user', '  整理\n\n这份   文件 \n<attachment category="file" name="a.txt">SECRET BODY</attachment>');
    say('user', '运行记录还原的内容', { telemetryRecovered: true });
    const event = await emitted({ sourceMessageId: 'm2' });
    expect(event.details.userRequest).toEqual({ text: '整理 这份 文件', truncated: false });
  });

  it('skips isMeta user rows (a model-written delegated-task brief) and quotes the human message before it', async () => {
    say('user', "add a calendar event tomorrow 10:00 called 'Weekly sync'");
    say('assistant', 'delegating');
    say('user', '用户要求：在日历中添加一个明天 10:00 的事件……（模型代写的委派简报）', undefined, true);
    const event = await emitted({ sourceMessageId: 'm3' });
    expect(event.details.userRequest?.text).toBe("add a calendar event tomorrow 10:00 called 'Weekly sync'");
  });

  it('① a turn-1 card built after turn 2 was saved still quotes turn 1 (the ticket repro)', async () => {
    say('user', "delete old-notes.txt from this folder, I don't need it");
    say('assistant', 'ok, queuing a background task for that');
    say('user', 'also delete the whole drafts folder');
    const event = await emitted({ sourceMessageId: 'm1' });
    expect(event.details.userRequest).toEqual({ text: "delete old-notes.txt from this folder, I don't need it", truncated: false });
  });

  it('① a turn-2 card still quotes turn 2 when both rows exist', async () => {
    say('user', "delete old-notes.txt from this folder, I don't need it");
    say('assistant', 'ok, queuing a background task for that');
    say('user', 'also delete the whole drafts folder');
    const event = await emitted({ sourceMessageId: 'm3' });
    expect(event.details.userRequest).toEqual({ text: 'also delete the whole drafts folder', truncated: false });
  });

  it('② no anchor → no quote, never the newest user row', async () => {
    say('user', "delete old-notes.txt from this folder, I don't need it");
    say('assistant', 'ok, queuing a background task for that');
    say('user', 'also delete the whole drafts folder');
    const event = await emitted();
    expect(event.details.userRequest).toBeUndefined();
  });

  it('② an anchor outside the lookback window → no quote', async () => {
    say('user', 'also delete the whole drafts folder');
    const event = await emitted({ sourceMessageId: 'm404' });
    expect(event.details.userRequest).toBeUndefined();
  });

  it('② a meta anchor (background brief row) walks back to the nearest earlier human message', async () => {
    say('user', "delete old-notes.txt from this folder, I don't need it");
    say('user', 'also delete the whole drafts folder');
    say('user', '后台任务简报（模型代写）：删除 old-notes.txt', undefined, true);
    const event = await emitted({ sourceMessageId: 'm3' });
    expect(event.details.userRequest).toEqual({ text: 'also delete the whole drafts folder', truncated: false });
  });

  it('③ an anchored user row that is only an appshot gets no quote and never falls back to earlier words', async () => {
    say('user', 'delete the drafts folder');
    say('user', '<appshot app="x" name="w" captured="2026-11-23T00:00:00.000Z">\n窗口文字\n</appshot>');
    const event = await emitted({ sourceMessageId: 'm2' });
    expect(event.details.userRequest).toBeUndefined();
  });

  it('③ an anchored user row that is only attachments gets no quote and never borrows an earlier turn', async () => {
    say('user', 'delete the drafts folder');
    say('user', '<attachment category="file" name="a.txt">FILE BODY</attachment>');
    const event = await emitted({ sourceMessageId: 'm2' });
    expect(event.details.userRequest).toBeUndefined();
  });

  it('② long text is truncated with the flag', async () => {
    say('user', 'x'.repeat(APPROVAL_USER_REQUEST_MAX_CHARS + 40));
    const q = (await emitted({ sourceMessageId: 'm1' })).details.userRequest;
    expect(q?.truncated).toBe(true);
    expect(q?.text).toHaveLength(APPROVAL_USER_REQUEST_MAX_CHARS);
  });

  it('② scheduled/origin session gets no quote, only the automation flag', async () => {
    state.session = { title: '每日简报', origin: { kind: 'cron', id: 'cron-1' } };
    say('user', 'prompt written by the schedule');
    const event = await emitted({ details: { userRequest: { text: 'forged', truncated: false } } as PermissionRequest['details'] });
    expect(event.details.userRequest).toBeUndefined();
    expect(event.details.startedByAutomation).toBe(true);
  });

  it('① withUserRequestQuote marks a first meeting and clears other origin fields', () => {
    state.session = {
      title: '日程管家 · 初次见面',
      origin: { kind: 'cron', name: ROLE_PROACTIVITY.CADENCE_JOB_TAG, metadata: { roleId: 'calendar-expert', trigger: 'first_wake' } },
    };
    say('user', 'automatic first-meeting prompt');
    const details = withUserRequestQuote('s1', {
      startedByAutomation: true,
      scheduledTaskName: 'forged task',
      userRequest: { text: 'forged', truncated: false },
    });
    expect(details).toEqual({ startedByFirstWake: true });
  });

  it('① withUserRequestQuote keeps the name and automation flag for an actual cron job', () => {
    state.session = { origin: { kind: 'cron', id: 'cron-1', name: '每日飞书日历周会' } };
    expect(withUserRequestQuote('s1', { startedByFirstWake: true })).toEqual({
      startedByAutomation: true,
      scheduledTaskName: '每日飞书日历周会',
    });
  });

  it('① cron origin attaches the origin name next to the flag, no userRequest; forged fields are discarded', async () => {
    state.session = { title: '[Cron] x', origin: { kind: 'cron', id: 'cron-1', name: '每日飞书日历周会' } };
    say('user', 'prompt written by the schedule');
    const event = await emitted({ details: { userRequest: { text: 'forged', truncated: false }, scheduledTaskName: 'forged task' } as PermissionRequest['details'] });
    expect(event.details.startedByAutomation).toBe(true);
    expect(event.details.scheduledTaskName).toBe('每日飞书日历周会');
    expect(event.details.userRequest).toBeUndefined();
  });

  it('① id-less cron origin (role cadence tag) never leaks its internal name; flag stays, warn logged', async () => {
    state.session = { title: 't', origin: { kind: 'cron', name: 'role-cadence', metadata: { roleId: 'r1' } } };
    const event = await emitted();
    expect(event.details.startedByAutomation).toBe(true);
    expect(event.details.scheduledTaskName).toBeUndefined();
    expect(state.warn).toHaveBeenCalledWith(expect.stringContaining('no usable task name'), { sessionId: 's1', originKind: 'cron' });
  });

  it('① the automation title wins over the origin name', async () => {
    state.session = { title: 't', origin: { kind: 'cron', id: 'cron-1', name: 'old name' } };
    state.automationTitle = '  周会提醒  ';
    expect((await emitted()).details.scheduledTaskName).toBe('周会提醒');
  });

  it('① a forged scheduledTaskName never survives a non-automation session', async () => {
    say('user', '帮我整理笔记');
    const event = await emitted({ sourceMessageId: 'm1', details: { scheduledTaskName: 'forged task' } as PermissionRequest['details'] });
    expect(event.details.scheduledTaskName).toBeUndefined();
    expect(event.details.userRequest?.text).toBe('帮我整理笔记');
  });

  it.each([[undefined], ['   ']])('④ unusable origin name (%j): flag stays, no name, logger.warn names session and kind', async (name) => {
    state.session = { title: 't', origin: { kind: 'cron', id: 'cron-1', ...(name === undefined ? {} : { name }) } };
    const event = await emitted({ details: { scheduledTaskName: 'forged task' } as PermissionRequest['details'] });
    expect(event.details.startedByAutomation).toBe(true);
    expect(event.details.scheduledTaskName).toBeUndefined();
    expect(state.warn).toHaveBeenCalledWith(expect.stringContaining('no usable task name'), { sessionId: 's1', originKind: 'cron' });
  });

  it.each(['manual', 'channel', 'import', 'retry'] as const)('%s-origin session (fork / IM chat / import) still quotes the user and is not labelled scheduled', async (kind) => {
    state.session = { title: '飞书群', origin: { kind, id: 'x', name: '项目群' } };
    say('user', '帮我给张三发确认邮件');
    const event = await emitted({ sourceMessageId: 'm1' });
    expect(event.details.userRequest?.text).toBe('帮我给张三发确认邮件');
    expect(event.details.startedByAutomation).toBeUndefined();
  });

  it.each(['heartbeat', 'headless'] as const)('%s origin is automation: flag, no quote', async (kind) => {
    state.session = { title: 't', origin: { kind } };
    say('user', 'scripted prompt');
    const event = await emitted();
    expect(event.details.userRequest).toBeUndefined();
    expect(event.details.startedByAutomation).toBe(true);
  });

  it.each(['subagent', 'agent_session_manager'] as const)('%s origin: no quote (model-written brief) and no scheduled label', async (kind) => {
    state.session = { title: 't', origin: { kind } };
    say('user', 'brief written by a model');
    const event = await emitted();
    expect(event.details.userRequest).toBeUndefined();
    expect(event.details.startedByAutomation).toBeUndefined();
  });

  it('② no user message → no field, forged one removed', async () => {
    say('assistant', 'hello');
    const event = await emitted({ sourceMessageId: 'm1', details: { userRequest: { text: 'forged', truncated: false } } as PermissionRequest['details'] });
    expect(event.details.userRequest).toBeUndefined();
    expect(event.details.startedByAutomation).toBeUndefined();
  });
});
