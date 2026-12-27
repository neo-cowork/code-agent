// ============================================================================
// set_role_proactivity 工具测试 — 真实 configService（临时数据目录）全链路：
// 合并语义（once_a_day 落每日简报 cron / 话题增删不整换）/ forceConfirm 审批卡复述
// 旧->新 / 拒绝不写 / 未知角色报名单 / 专家 thread 默认目标 / 无人值守挡板。
// ============================================================================

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';
import os from 'os';
import { HostReasonCode } from '../../../../src/shared/contract/permission';
import type { RoleProactivityConfig } from '../../../../src/shared/contract/roleAssets';
import type { CanUseToolFn, ToolResult } from '../../../../src/host/protocol/tools';

const mockConfigDir = vi.hoisted(() => ({ dir: '' }));
const mockSession = vi.hoisted(() => ({ value: null as null | { metadata?: Record<string, unknown> } }));
const cronJobs = vi.hoisted(() => ({
  created: [] as Array<Record<string, unknown>>,
  updated: [] as Array<Record<string, unknown>>,
  removed: [] as Array<unknown>,
  existing: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../../src/host/config/configPaths', () => ({
  getUserConfigDir: () => mockConfigDir.dir,
  getAgentsMdDir: () => ({ user: path.join(mockConfigDir.dir, 'agents') }),
}));

vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

vi.mock('../../../../src/host/services/infra/sessionManager', () => ({
  getSessionManager: () => ({ getSession: async () => mockSession.value }),
}));

vi.mock('../../../../src/host/cron/cronService', () => ({
  getCronService: () => ({
    listJobs: () => cronJobs.existing,
    createJob: async (job: Record<string, unknown>) => { cronJobs.created.push(job); return job; },
    updateJob: async (id: unknown, patch: Record<string, unknown>) => { cronJobs.updated.push({ id, patch }); },
    deleteJob: async (id: unknown) => { cronJobs.removed.push(id); },
  }),
}));

// agentRegistry 未初始化：resolveAgent 走 undefined（frontmatter 层不参与，settings 覆盖层说话）
vi.mock('../../../../src/host/agent/agentRegistry', () => ({
  resolveAgent: () => undefined,
}));

// 真实 configService（每测试 vi.resetModules 后动态 import，单例指向临时 config.json）。
// CODE_AGENT_WEB_MODE=true 让 getSettingsFromKeychain 短路（不碰真机 Keychain）。
vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');

type ToolModule = typeof import('../../../../src/host/tools/modules/roleAuthoring/setRoleProactivity');
type ConfigMod = typeof import('../../../../src/host/services/core/configService');
type RoleProactivityMod = typeof import('../../../../src/host/services/roleAssets/roleProactivity');
type ModesMod = typeof import('../../../../src/host/permissions/modes');

let toolModule: ToolModule;
let configMod: ConfigMod;
let roleProactivityMod: RoleProactivityMod;
let modesMod: ModesMod;

const allow = vi.fn(async (_toolName: string, _input: Record<string, unknown>, _reason?: string, _hint?: unknown) => ({ allow: true } as const));
const deny = vi.fn(async (_toolName: string, _input: Record<string, unknown>, _reason?: string, _hint?: unknown) => ({ allow: false, reason: 'user denied', denialSource: 'user' as const } as const));

function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    sessionId: 'sess-attended',
    workingDir: mockConfigDir.dir,
    abortSignal: { aborted: false } as AbortSignal,
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    emit: vi.fn(),
    ...overrides,
  };
}

async function seedOverride(roleId: string, config: RoleProactivityConfig): Promise<void> {
  await configMod.getConfigService().updateSettings({
    roleAssets: { proactivity: { roles: { [roleId]: config } } },
  });
}

async function readStoredOverride(roleId: string): Promise<Record<string, unknown> | undefined> {
  const settings = configMod.getConfigService().getSettings();
  return (settings as unknown as {
    roleAssets?: { proactivity?: { roles?: Record<string, Record<string, unknown>> } };
  }).roleAssets?.proactivity?.roles?.[roleId];
}

/** expect(result.ok).toBe(false) 不做类型收窄——统一走这个 helper 拿到收窄后的失败分支 */
function expectFail(result: ToolResult<string>): Extract<ToolResult<string>, { ok: false }> {
  expect(result.ok).toBe(false);
  return result as Extract<ToolResult<string>, { ok: false }>;
}

async function readConfigJsonBytes(): Promise<Buffer> {
  return fs.readFile(path.join(mockConfigDir.dir, 'config.json'));
}

beforeEach(async () => {
  mockConfigDir.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'set-role-proactivity-'));
  mockSession.value = null;
  cronJobs.created = []; cronJobs.updated = []; cronJobs.removed = []; cronJobs.existing = [];
  vi.resetModules();
  toolModule = await import('../../../../src/host/tools/modules/roleAuthoring/setRoleProactivity');
  configMod = await import('../../../../src/host/services/core/configService');
  roleProactivityMod = await import('../../../../src/host/services/roleAssets/roleProactivity');
  modesMod = await import('../../../../src/host/permissions/modes');
  const service = configMod.getConfigService() as unknown as { configPath: string; initialize: () => Promise<void> };
  service.configPath = path.join(mockConfigDir.dir, 'config.json');
  await service.initialize();
  // 两个持久化角色：研究员（主要目标）与 写手（占位，名单断言用）
  await fs.mkdir(path.join(mockConfigDir.dir, 'roles', '研究员'), { recursive: true });
  await fs.mkdir(path.join(mockConfigDir.dir, 'roles', '写手'), { recursive: true });
  allow.mockClear(); deny.mockClear();
});

afterEach(async () => {
  await fs.rm(mockConfigDir.dir, { recursive: true, force: true });
});

describe('set_role_proactivity（真实 configService，临时数据目录）', () => {
  it('requires clarification before proposing quiet hours with a missing end time', () => {
    const { description } = toolModule.setRoleProactivityModule.schema;
    expect(description).toContain('晚上十点后别打扰我');
    expect(description).toContain('ask for the missing end time');
    expect(description).toContain('Do not guess, give examples or options');
  });

  it('① once_a_day + 不提天气：realtime(每3小时) -> daily(每天09:00)，exclude 在原列表上追加', async () => {
    await seedOverride('研究员', {
      level: 'realtime',
      cadence: '0 0 */3 * * *',
      topicsExclude: ['股票'],
    });
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute(
      { roleId: '研究员', once_a_day: true, add_exclude: ['天气'] },
      makeCtx(),
      allow,
    );

    expect(result.ok).toBe(true);
    const stored = await readStoredOverride('研究员');
    expect(stored).toMatchObject({
      level: 'daily',
      cadence: '0 0 9 * * *',
      topicsExclude: ['股票', '天气'],
    });
    // 写路径含 cadence cron 同步：为 daily 档注册每天 09:00 的 role-wake job
    expect(cronJobs.created).toHaveLength(1);
    expect(cronJobs.created[0]).toMatchObject({
      schedule: { type: 'cron', expression: '0 0 9 * * *' },
      action: { type: 'role-wake', roleId: '研究员' },
    });
    // ④（host 半）：写后有效配置 = detail IPC 的 proactivity 字段同一读路径
    await expect(roleProactivityMod.resolveRoleProactivityConfig('研究员')).resolves.toMatchObject({
      level: 'daily',
      cadence: '0 0 9 * * *',
      topicsExclude: ['股票', '天气'],
    });
  });

  it('② 审批卡：forceConfirm + 旧->新复述（档位/频率/话题），details 带 before/after', async () => {
    await seedOverride('研究员', {
      level: 'realtime',
      cadence: '0 0 */3 * * *',
      quietHours: { start: '23:00', end: '07:00' },
      topicsExclude: ['股票'],
    });
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    // 通用 executor 不应先弹一张无复述的写权限卡；handler 的 forceConfirm 是唯一审批。
    expect(toolModule.setRoleProactivityModule.schema).toMatchObject({
      permissionLevel: 'write',
      requiresPermission: false,
    });
    await handler.execute(
      { roleId: '研究员', once_a_day: true, add_exclude: ['天气'] },
      makeCtx(),
      allow,
    );

    expect(allow).toHaveBeenCalledTimes(1);
    const [toolName, , reason, hint] = allow.mock.calls[0] as [string, Record<string, unknown>, string | undefined, Parameters<CanUseToolFn>[3] | undefined];
    expect(toolName).toBe('set_role_proactivity');
    expect(hint).toMatchObject({ forceConfirm: true, sessionId: 'sess-attended', type: 'command' });
    expect(reason).toContain('角色「研究员」主动性调整');
    expect(reason).toContain('实时介入');
    expect(reason).toContain('每日简报');
    expect(reason).toContain('每天 09:00');
    expect(reason).toContain('永远别提：+ 天气');
    expect(reason).toContain('免打扰时段：未变');
    // 真审批请求读的是 hint.reason（shadowAdapter 优先于第 3 参），两处都必须是同一份复述。
    const hintRecord = hint as {
      reason?: string;
      details?: { before?: unknown; after?: unknown; preview?: { summary?: string }; changes?: string };
    };
    expect(hintRecord.reason).toBe(reason);
    expect(hintRecord.reason).toContain('实时介入');
    expect(hintRecord.reason).toContain('每天 09:00');
    expect(hintRecord.details?.preview?.summary).toBe(reason);
    expect(hintRecord.details?.changes).toBe(reason);
    expect(hintRecord.details).toMatchObject({
      roleId: '研究员',
      before: { level: 'realtime' },
      after: { level: 'daily', cadence: '0 0 9 * * *' },
    });
  });

  it.each(['zh', 'en'] as const)('distinguishes a level change from a daily schedule, preserving other settings (%s)', async (language) => {
    const config = configMod.getConfigService();
    await config.updateSettings({ ui: { ...config.getSettings().ui, language } });
    const roleId = '研究员';
    const custom = {
      quietHours: { start: '22:15', end: '07:45' },
      topicsInclude: ['research'],
      topicsExclude: ['sports'],
    };
    const current = { ...custom, level: 'realtime' as const, cadence: '0 0 */3 * * *' };
    await seedOverride(roleId, current);
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const retained = { ...current, level: 'daily' as const };
    const daily = { ...retained, cadence: '0 0 9 * * *' };
    const label = language === 'zh' ? '定时唤醒不变：每 3 小时' : 'Scheduled wakes unchanged: Every 3 hours';

    cronJobs.existing = [{
      id: 'wake', name: 'Research watch', description: 'Competitor updates',
      action: { type: 'role-wake', roleId }, schedule: { type: 'cron', expression: current.cadence },
    }];
    const levelOnly = await handler.execute({ roleId, level: 'daily' }, makeCtx(), allow);
    expect(allow).toHaveBeenCalledTimes(1);
    const [, , reason, hint] = allow.mock.calls[0];
    expect(reason).toContain(label);
    expect(reason).not.toContain('09:00');
    expect(hint).toMatchObject({
      forceConfirm: true, details: { before: current, after: retained, preview: { summary: reason }, changes: reason },
    });
    const wakeChanged = language === 'zh' ? '定时唤醒任务已更新为每天 09:00' : 'Scheduled wake updated to Daily at 09:00';
    expect(levelOnly.ok && levelOnly.output).toContain(label);
    expect(levelOnly.ok && levelOnly.output).not.toContain(wakeChanged);
    expect(await readStoredOverride(roleId)).toMatchObject(retained);
    expect(cronJobs.updated).toHaveLength(0);
    expect(cronJobs.created).toHaveLength(0);

    // The level now already says "Daily brief". Scheduling once a day still needs a new approval.
    const before = await readConfigJsonBytes();
    const declined = await handler.execute({ roleId, once_a_day: true }, makeCtx(), deny);
    expect(expectFail(declined).code).toBe('PERMISSION_DENIED');
    expect(deny.mock.calls[0][3]).toMatchObject({ forceConfirm: true, details: { before: retained, after: daily } });
    expect(deny.mock.calls[0][2]).toContain('09:00');
    expect(deny.mock.calls[0][2]).not.toContain(label);
    expect(await readConfigJsonBytes()).toEqual(before);
    expect(cronJobs.updated).toHaveLength(0);

    const approved = await handler.execute({ roleId, once_a_day: true }, makeCtx(), allow);
    expect(allow).toHaveBeenCalledTimes(2);
    expect(allow.mock.calls[1][3]).toMatchObject({ forceConfirm: true, details: { before: retained, after: daily } });
    expect(approved.ok).toBe(true);
    expect(approved.ok && approved.output).toContain(wakeChanged);
    expect(await readStoredOverride(roleId)).toMatchObject(daily);
    expect(cronJobs.updated).toEqual([{ id: 'wake', patch: { schedule: { type: 'cron', expression: daily.cadence } } }]);
    expect(cronJobs.created).toHaveLength(0);
    expect(cronJobs.removed).toHaveLength(0);
  });

  it('① remove_exclude 只移除指定话题，其余保留', async () => {
    await seedOverride('研究员', {
      level: 'daily',
      cadence: '0 0 9 * * *',
      topicsExclude: ['天气', '股票', '基金'],
    });
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute(
      { roleId: '研究员', remove_exclude: ['天气'] },
      makeCtx(),
      allow,
    );

    expect(result.ok).toBe(true);
    expect(await readStoredOverride('研究员')).toMatchObject({
      level: 'daily',
      topicsExclude: ['股票', '基金'],
    });
  });

  it('① 拒绝（deny）：审批卡弹了，但落盘配置逐字节不变', async () => {
    await seedOverride('研究员', {
      level: 'realtime',
      cadence: '0 0 */3 * * *',
      topicsExclude: ['股票'],
    });
    const before = await readConfigJsonBytes();
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute(
      { roleId: '研究员', once_a_day: true, add_exclude: ['天气'] },
      makeCtx(),
      deny,
    );

    const denied = expectFail(result);
    expect(denied.code).toBe('PERMISSION_DENIED');
    expect(denied.error).toMatch(/declined|closed/i);
    expect(denied.error).toMatch(/unchanged/i);
    expect(denied.meta).toMatchObject({
      roleId: '研究员',
      changed: false,
      denialSource: 'user',
      executionStarted: false,
      hostReason: { code: HostReasonCode.PermissionDeniedByUser },
    });
    expect(deny).toHaveBeenCalledTimes(1); // 审批确实被问了（forceConfirm 卡）
    const after = await readConfigJsonBytes();
    expect(after.equals(before)).toBe(true); // 字节级一致 = 什么都没写
    expect(cronJobs.created).toHaveLength(0); // cron 同步也没跑
  });

  it('① 审批链路抛错（无 denialSource）：不得伪装成用户拒绝，保留原始错误并让终态报写失败', async () => {
    await seedOverride('研究员', {
      level: 'realtime',
      cadence: '0 0 */3 * * *',
    });
    const before = await readConfigJsonBytes();
    const systemErrorDeny: CanUseToolFn = vi.fn(async () => ({ allow: false, reason: 'permission check threw' }));
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute(
      { roleId: '研究员', once_a_day: true },
      makeCtx(),
      systemErrorDeny,
    );

    const denied = expectFail(result);
    expect(denied.code).toBe('PERMISSION_DENIED');
    expect(denied.error).toBe('permission denied: permission check threw');
    expect(denied.meta?.denialSource).toBeUndefined();
    expect(denied.meta?.hostReason).toBeUndefined();
    expect((await readConfigJsonBytes()).equals(before)).toBe(true);
  });

  it('② 未知 roleId：报名单，不弹审批卡', async () => {
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute(
      { roleId: '不存在的角色', level: 'daily' },
      makeCtx(),
      allow,
    );

    const unknown = expectFail(result);
    expect(unknown.code).toBe('INVALID_ARGS');
    expect(unknown.error).toContain('Unknown role "不存在的角色"');
    expect(unknown.error).toContain('研究员');
    expect(unknown.error).toContain('写手');
    expect(allow).not.toHaveBeenCalled();
  });

  it('缺 roleId 且会话无专家 thread 标记：报错并给出可用角色', async () => {
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute({ level: 'daily' }, makeCtx(), allow);

    const missing = expectFail(result);
    expect(missing.code).toBe('INVALID_ARGS');
    expect(missing.error).toContain('roleId is required');
    expect(missing.error).toContain('研究员');
    expect(missing.error).toContain('写手');
    expect(allow).not.toHaveBeenCalled();
  });

  it('缺 roleId 时默认取会话专家 thread 的角色', async () => {
    mockSession.value = { metadata: { expertThread: { roleId: '研究员', setAt: 1 } } };
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute({ once_a_day: true }, makeCtx(), allow);

    expect(result.ok).toBe(true);
    expect(await readStoredOverride('研究员')).toMatchObject({ level: 'daily', cadence: '0 0 9 * * *' });
  });

  it('④ 无人值守（cron/巡检/channel 标记）会话直接挡板，不弹卡不写', async () => {
    modesMod.getPermissionModeManager().markUnattendedSession('sess-unattended');
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute(
      { roleId: '研究员', once_a_day: true },
      makeCtx({ sessionId: 'sess-unattended' }),
      allow,
    );

    const blocked = expectFail(result);
    expect(blocked.code).toBe('UNATTENDED_UNSUPPORTED');
    expect(allow).not.toHaveBeenCalled();
    expect(await readStoredOverride('研究员')).toBeUndefined();
  });

  it('quiet_hours：HH:mm 校验 + start=end 拒绝 + null 清除', async () => {
    const handler = await toolModule.setRoleProactivityModule.createHandler();

    const bad1 = await handler.execute(
      { roleId: '研究员', quiet_hours: { start: '25:00', end: '08:00' } },
      makeCtx(), allow,
    );
    expect(expectFail(bad1).code).toBe('INVALID_ARGS');

    const bad2 = await handler.execute(
      { roleId: '研究员', quiet_hours: { start: '22:00', end: '22:00' } },
      makeCtx(), allow,
    );
    expect(expectFail(bad2).code).toBe('INVALID_ARGS');

    await seedOverride('研究员', {
      level: 'daily',
      quietHours: { start: '23:00', end: '07:00' },
    });
    const clear = await handler.execute({ roleId: '研究员', quiet_hours: null }, makeCtx(), allow);
    expect(clear.ok).toBe(true);
    expect(await readStoredOverride('研究员')).toMatchObject({ quietHours: null });

    const set = await handler.execute(
      { roleId: '研究员', quiet_hours: { start: '22:00', end: '08:00' } },
      makeCtx(), allow,
    );
    expect(set.ok).toBe(true);
    expect(await readStoredOverride('研究员')).toMatchObject({
      quietHours: { start: '22:00', end: '08:00' },
    });
  });

  it('once_a_day 与 level 冲突直接拒绝；level 非法值拒绝', async () => {
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const conflict = await handler.execute(
      { roleId: '研究员', once_a_day: true, level: 'realtime' },
      makeCtx(), allow,
    );
    expect(expectFail(conflict).code).toBe('INVALID_ARGS');

    const badLevel = await handler.execute(
      { roleId: '研究员', level: 'always-on' },
      makeCtx(), allow,
    );
    expect(expectFail(badLevel).code).toBe('INVALID_ARGS');
    expect(allow).not.toHaveBeenCalled();
  });

  it('无变化（no-op）不弹审批卡，直接说明当前配置', async () => {
    await seedOverride('研究员', { level: 'daily', cadence: '0 0 9 * * *' });
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute({ roleId: '研究员', level: 'daily' }, makeCtx(), allow);

    expect(result.ok).toBe(true);
    expect(allow).not.toHaveBeenCalled();
    expect(result.ok === true && result.output).toContain('没有需要变更的内容');
  });
});

describe('set_role_proactivity English UI (ui.language: en)', () => {
  const HAN = /[\u4e00-\u9fff]/;

  beforeEach(async () => {
    const config = configMod.getConfigService();
    await config.updateSettings({ ui: { ...config.getSettings().ui, language: 'en' } });
    await fs.mkdir(path.join(mockConfigDir.dir, 'roles', 'researcher'), { recursive: true });
  });

  it.each(['decline', 'approve'] as const)('uses the card name for the %s reply and the thread ID for writes', async (decision) => {
    const roleId = '溯真';
    const name = 'Suzhen';
    await fs.mkdir(path.join(mockConfigDir.dir, 'roles', roleId));
    // A second role with the same visible name must never become the write target.
    await fs.mkdir(path.join(mockConfigDir.dir, 'roles', name));
    mockSession.value = { metadata: { expertThread: { roleId, setAt: 1 } } };
    await seedOverride(roleId, { level: 'realtime', cadence: '0 0 */3 * * *' });
    const before = await readConfigJsonBytes();
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const confirm = decision === 'approve' ? allow : deny;
    const result = await handler.execute({ once_a_day: true }, makeCtx(), confirm);

    expect(confirm).toHaveBeenCalledTimes(1);
    const [, , reason, hint] = confirm.mock.calls[0];
    expect(hint).toMatchObject({ forceConfirm: true, details: { roleId } });
    expect(result.meta).toMatchObject({ roleId, changed: decision === 'approve' });
    expect(await readStoredOverride(name)).toBeUndefined();
    const reply = result.ok ? result.output : result.error;
    expect(reply).not.toContain(roleId);
    expect(reply).toContain(name);
    expect(reason).toContain('Role "Suzhen" proactivity changes');
    expect(reason).not.toContain(roleId);
    if (decision === 'decline') {
      expect(reply).toContain('one short plain-text sentence');
      expect(expectFail(result).meta?.denialSource).toBe('user');
      expect(await readConfigJsonBytes()).toEqual(before);
      expect(cronJobs.created).toHaveLength(0);
      return;
    }
    expect(result.ok).toBe(true);
    expect(await readStoredOverride(roleId)).toMatchObject({ level: 'daily', cadence: '0 0 9 * * *' });
    expect(cronJobs.created).toMatchObject([{ action: { roleId } }]);

    const replay = await handler.execute({ once_a_day: true }, makeCtx(), allow);
    expect(replay).toMatchObject({ ok: true, meta: { roleId, changed: false } });
    expect(replay.ok && replay.output).toContain(name);
    expect(replay.ok && replay.output).not.toContain(roleId);
    expect(allow).toHaveBeenCalledTimes(1);
    expect(cronJobs.created).toHaveLength(1);
  });

  it('does not write when the turn is cancelled while the confirmation card is open', async () => {
    await seedOverride('研究员', { level: 'realtime', cadence: '0 0 */3 * * *' });
    const before = await readConfigJsonBytes();
    const controller = new AbortController();
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute(
      { roleId: '研究员', once_a_day: true },
      makeCtx({ abortSignal: controller.signal }),
      async () => {
        controller.abort();
        return { allow: true };
      },
    );
    expect(expectFail(result).code).toBe('ABORTED');
    expect(await readConfigJsonBytes()).toEqual(before);
    expect(cronJobs.created).toHaveLength(0);
  });

  it('restates the card old -> new in English and confirms in English', async () => {
    await seedOverride('researcher', {
      level: 'realtime',
      cadence: '0 0 */3 * * *',
      quietHours: { start: '23:00', end: '07:00' },
      topicsExclude: ['stocks'],
    });
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute(
      { roleId: 'researcher', once_a_day: true, add_exclude: ['weather', 'sports'] },
      makeCtx(),
      allow,
    );

    expect(allow).toHaveBeenCalledTimes(1);
    const [, , reason, hint] = allow.mock.calls[0] as [string, Record<string, unknown>, string | undefined, Parameters<CanUseToolFn>[3] | undefined];
    const expected = [
      'Role "researcher" proactivity changes:',
      'How often to interrupt: Real-time (Every 3 hours) -> Daily brief (Daily at 09:00)',
      'Never mention: + weather, sports',
      'Quiet hours: unchanged',
    ].join('\n');
    const hintRecord = hint as { reason?: string; details?: { preview?: { summary?: string }; changes?: string } };
    expect(hintRecord.details?.preview?.summary).toBe(expected);
    expect(hintRecord.details?.preview?.summary).not.toMatch(HAN);
    expect(hintRecord.reason).toBe(expected);
    expect(hintRecord.details?.changes).toBe(expected);
    expect(reason).toBe(expected);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.output.startsWith(`Updated proactivity for "researcher" as the user confirmed:\n${expected}\nScheduled task sync: `)).toBe(true);
    expect(result.output).toContain('Confirm to the user in one sentence that the change is in effect.');
    expect(result.output).not.toMatch(HAN);
  });

  it('restates quiet-hour changes with "to" and "Not set" in English', async () => {
    await seedOverride('researcher', {
      level: 'daily',
      quietHours: { start: '23:00', end: '07:00' },
    });
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    await handler.execute({ roleId: 'researcher', quiet_hours: { start: '22:00', end: '08:00' } }, makeCtx(), allow);
    await handler.execute({ roleId: 'researcher', quiet_hours: null }, makeCtx(), allow);

    const summaries = allow.mock.calls.map((call) => (call[3] as { details?: { preview?: { summary?: string } } }).details?.preview?.summary);
    expect(summaries).toEqual([
      'Role "researcher" proactivity changes:\nQuiet hours: 23:00 to 07:00 -> 22:00 to 08:00',
      'Role "researcher" proactivity changes:\nQuiet hours: 22:00 to 08:00 -> Not set',
    ]);
    for (const summary of summaries) expect(summary).not.toMatch(HAN);
  });

  it('explains a no-op in English without showing a card', async () => {
    await seedOverride('researcher', { level: 'daily', cadence: '0 0 9 * * *' });
    const handler = await toolModule.setRoleProactivityModule.createHandler();
    const result = await handler.execute({ roleId: 'researcher', level: 'daily' }, makeCtx(), allow);

    expect(result.ok).toBe(true);
    expect(allow).not.toHaveBeenCalled();
    if (!result.ok) return;
    expect(result.output).toBe('Role "researcher" proactivity settings need no change; no confirmation card was shown. Current: Daily brief (Daily at 09:00).');
    expect(result.output).not.toMatch(HAN);
  });
});
