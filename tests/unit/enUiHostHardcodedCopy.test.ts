// English UI must show no Han in the three host-side copies fixed here; stored values and history filters stay Chinese.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_ROLES, RETIRED_BUILTIN_ROLE_VISUALS } from '../../src/host/services/roleAssets/builtinRoles';
import { localizeBuiltinRoleCopy } from '../../src/shared/localizeBuiltinRoleCopy';
import { localizeCronSessionTitle, localizeRoleWakeTitle } from '../../src/shared/cronSessionTitle';
import { ROLE_PROACTIVITY, RUN_ERROR_CODE_MAX_ITERATIONS } from '../../src/shared/constants';
import { BackgroundTaskManager } from '../../src/host/session/backgroundTaskManager';
import { isSyntheticWakeTask } from '../../src/host/services/roleAssets/roleWriteBack';
import { lastWakeDateFromHistory } from '../../src/host/services/roleAssets/roleWakeFindWork';
import { buildApprovalNotification } from '../../src/host/services/infra/approvalNotification';

const HAN = /\p{Script=Han}/u;
const { sessionManager, notifyTaskComplete, settings } = vi.hoisted(() => ({
  sessionManager: { getSession: vi.fn(), getSessionTitle: vi.fn(), getMessages: vi.fn() },
  notifyTaskComplete: vi.fn(),
  settings: { language: 'en' as 'en' | 'zh', storedTitle: '' },
}));
vi.mock('../../src/host/services/core/databaseService', () => ({
  getDatabase: () => ({ getSession: () => ({ title: settings.storedTitle }) }),
}));
vi.mock('../../src/host/services/auth/authService', () => ({ getAuthService: () => ({ getCurrentUser: () => null }) }));
vi.mock('../../src/host/services', () => ({
  getSessionManager: () => sessionManager,
  notificationService: { notifyTaskComplete },
}));
vi.mock('../../src/host/services/infra/notificationHeldStore', () => ({ readHeldFile: () => [], writeHeldFile: () => undefined }));
vi.mock('../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ ui: { language: settings.language } }) }),
}));

const WAKE = ROLE_PROACTIVITY.WAKE_SESSION_TITLE_PREFIX;
const factoryDescription = (agentMd: string) => /^description: (.*)$/m.exec(agentMd)?.[1] ?? '';

describe('built-in expert copy in English UI', () => {
  it.each(BUILTIN_ROLES.map((role) => [role.id, role] as const))('%s has English description, tags and quick prompts', (id, role) => {
    const out = localizeBuiltinRoleCopy(id, {
      description: factoryDescription(role.agentMd), tags: role.visual.tags, quickPrompts: role.visual.quickPrompts,
    }, 'en');
    expect(out.description).not.toBe(factoryDescription(role.agentMd));
    for (const text of [out.description, ...out.tags, ...out.quickPrompts]) {
      expect(text).toBeTruthy();
      expect(text).not.toMatch(HAN);
    }
    expect(out.tags).toHaveLength(role.visual.tags.length);
    expect(out.quickPrompts).toHaveLength(role.visual.quickPrompts.length);
  });

  it('covers the retired researcher visual', () => {
    const v = RETIRED_BUILTIN_ROLE_VISUALS['研究员'];
    const out = localizeBuiltinRoleCopy('研究员', { tags: v.tags, quickPrompts: v.quickPrompts }, 'en');
    for (const text of [...out.tags, ...out.quickPrompts]) expect(text).not.toMatch(HAN);
  });

  it('keeps zh, user-edited descriptions and user-created roles unchanged', () => {
    const role = BUILTIN_ROLES[0];
    const copy = { description: factoryDescription(role.agentMd), tags: role.visual.tags, quickPrompts: role.visual.quickPrompts };
    expect(localizeBuiltinRoleCopy(role.id, copy, 'zh')).toBe(copy);
    expect(localizeBuiltinRoleCopy(role.id, { ...copy, description: '我改过的描述' }, 'en').description).toBe('我改过的描述');
    expect(localizeBuiltinRoleCopy('我的专家', copy, 'en')).toBe(copy);
  });

  it('keeps tags and quick prompts the user edited and translates only the factory items', () => {
    const role = BUILTIN_ROLES.find((candidate) => candidate.id === '牧之')!;
    const edited = { tags: ['我加的标签', 'constructor'], quickPrompts: ['帮我把这季度的路线图排一下'] };
    expect(localizeBuiltinRoleCopy(role.id, edited, 'en')).toEqual(edited);

    const [firstTag, , lastTag] = role.visual.tags;
    const [, secondPrompt, thirdPrompt] = role.visual.quickPrompts;
    expect(localizeBuiltinRoleCopy(role.id, {
      tags: [firstTag, '我加的标签', lastTag],
      quickPrompts: ['帮我把这季度的路线图排一下', secondPrompt, thirdPrompt],
    }, 'en')).toEqual({
      tags: ['Requirements', '我加的标签', 'Review prep'],
      quickPrompts: ['帮我把这季度的路线图排一下', 'Turn these requirements into a PRD engineering can start from', 'Next week is the review. Help me prepare a one-pager and likely questions'],
    });
  });
});

describe('role wake titles', () => {
  it('recognizes a legacy persisted wake title independently of today’s prefix', () => {
    const stored = '牧之 · 主动巡检 11-25 09:00';
    expect(localizeRoleWakeTitle(stored, 'en')).toBe('Muzhi · Proactive check 11-25 09:00');
    expect(localizeRoleWakeTitle(stored, 'zh')).toBe(stored);
  });

  it.each([
    [`牧之 · ${WAKE} 11-25 09:00`, 'Muzhi · Proactive check 11-25 09:00'],
    [`牧之 · ${WAKE}`, 'Muzhi · Proactive check'],
    [`我的专家 · ${WAKE} 11-25 09:00`, '我的专家 · Proactive check 11-25 09:00'],
    [`2026-11-25 ${WAKE}`, '2026-11-25 Proactive check'],
    ['牧之', 'Muzhi'], // an expert thread is titled with the bare roleId
  ])('renders %s in English and keeps zh', (stored, en) => {
    expect(localizeRoleWakeTitle(stored, 'en')).toBe(en);
    expect(localizeCronSessionTitle(stored, 'en')).toBe(en);
    expect(localizeRoleWakeTitle(stored, 'zh')).toBe(stored);
    expect(localizeCronSessionTitle(stored, 'zh')).toBe(stored);
  });

  it('no Han for every built-in role id', () => {
    for (const role of BUILTIN_ROLES) {
      expect(localizeRoleWakeTitle(`${role.id} · ${WAKE} 11-25 09:00`, 'en')).not.toMatch(HAN);
    }
  });

  it('history filters still match stored Chinese lines while ui.language=en', () => {
    settings.language = 'en';
    expect(isSyntheticWakeTask(`${WAKE}（cadence 触发）`)).toBe(true);
    expect(lastWakeDateFromHistory([`- 2026-11-20 | ${WAKE}(cadence) | - | 摘要`])).toBeDefined();
  });
});

describe('approval notification title for a role wake session and an expert thread', () => {
  it.each([
    [`牧之 · ${WAKE} 11-25 09:00`, 'Approval needed: Muzhi · Proactive check 11-25 09:00'],
    ['牧之', 'Approval needed: Muzhi'],
    ['我的周报', 'Approval needed: 我的周报'], // a title the user wrote is shown as is
  ])('stored %s', (stored, en) => {
    settings.storedTitle = stored;
    settings.language = 'en';
    expect(buildApprovalNotification('Write', 'approval', 's-1').title).toBe(en);
    settings.language = 'zh';
    expect(buildApprovalNotification('Write', 'approval', 's-1').title).toContain(stored);
  });
});

describe('background task failure notification body', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    sessionManager.getMessages.mockResolvedValue([]);
    sessionManager.getSessionTitle.mockReturnValue('Review the contract');
  });

  async function fail(error?: string) {
    const manager = new BackgroundTaskManager();
    sessionManager.getSession.mockResolvedValue({ title: 'Review the contract', messages: [] });
    await manager.moveToBackground('s-1');
    await manager.markFailed('s-1', error);
    return notifyTaskComplete.mock.calls[0][0].summary as string;
  }

  it.each([[RUN_ERROR_CODE_MAX_ITERATIONS], ['Provider auth failure'], [undefined]])('en body has no Han for %s', async (error) => {
    settings.language = 'en';
    expect(await fail(error)).not.toMatch(HAN);
  });

  it('zh body stays Chinese', async () => {
    settings.language = 'zh';
    expect(await fail(undefined)).toBe('任务失败: 未知错误');
    notifyTaskComplete.mockClear();
    expect(await fail(RUN_ERROR_CODE_MAX_ITERATIONS)).toContain('最大执行轮次');
  });
});

describe('realtime role wake desktop notification (production notificationService)', () => {
  beforeEach(() => { vi.stubEnv('CODE_AGENT_NOTIFICATION_DRY_RUN', '1'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  async function wake(lang: 'en' | 'zh', roleId: string, body: string) {
    settings.language = lang;
    vi.resetModules();
    const { notificationService: service } = await import('../../src/host/services/infra/notificationService');
    service.notifyRoleWakeOutput({ sessionId: 'wake-1', title: `${roleId} · ${WAKE}`, body, roleId });
    return service.getRecentNotifications().at(-1)!;
  }

  it('en title and fallback body have no Han', async () => {
    const entry = await wake('en', '牧之', '');
    expect(entry.title).toBe('Muzhi · Proactive check');
    expect(entry.body).toBe('Muzhi produced new output');
    expect(`${entry.title}${entry.body}`).not.toMatch(HAN);
  });

  it('zh title and fallback body stay Chinese', async () => {
    const entry = await wake('zh', '牧之', '');
    expect(entry.title).toBe(`牧之 · ${WAKE}`);
    expect(entry.body).toBe('角色 牧之 醒来产出了新内容');
  });
});
