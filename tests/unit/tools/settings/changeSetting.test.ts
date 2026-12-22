// view_settings / change_setting —— 真实 configService（临时数据目录）：改得进、落得了盘、
// 撤得回、名单外改不动、用户不在场改不动，并且改完真的通知到界面和通话。
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zhSettings } from '../../../../src/renderer/i18n/zhSettings';
import { enSettings } from '../../../../src/renderer/i18n/enSettings';

const state = vi.hoisted(() => ({ refreshVoice: vi.fn(), syncMemory: vi.fn() }));
vi.mock('../../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));
vi.mock('../../../../src/host/services/capabilities/hostCapabilityPorts', () => ({ refreshRegisteredVoiceInstructions: state.refreshVoice }));
vi.mock('../../../../src/host/lightMemory/consolidationJobSync', () => ({ syncMemoryConsolidationJob: state.syncMemory }));
vi.stubEnv('CODE_AGENT_WEB_MODE', 'true');

// 快捷键默认值按平台不同，固定成 macOS，免得 Linux CI 上断言变空
const realPlatform = process.platform;
Object.defineProperty(process, 'platform', { value: 'darwin' });
afterAll(() => { Object.defineProperty(process, 'platform', { value: realPlatform }); });

const SESSION = 'settings-chat';
let dir: string;
let mods: Awaited<ReturnType<typeof load>>;
let events: unknown[];

async function load() {
  vi.resetModules();
  const [change, view, config, modes, bridge, sync, list] = await Promise.all([
    import('../../../../src/host/tools/modules/settings/changeSetting'),
    import('../../../../src/host/tools/modules/settings/viewSettings'),
    import('../../../../src/host/services/core/configService'),
    import('../../../../src/host/permissions/modes'),
    import('../../../../src/host/platform/windowBridge'),
    import('../../../../src/host/services/settings/applySettingsUpdate'),
    import('../../../../src/host/services/settings/agentSettings'),
  ]);
  return { change, view, config, modes, bridge, sync, list };
}

const context = (sessionId = SESSION) => ({ sessionId, workingDir: dir, abortSignal: new AbortController().signal, emit: vi.fn() }) as never;
const canUseTool = vi.fn(async () => ({ allow: true }) as const);

async function change(args: Record<string, unknown>, sessionId?: string) {
  const handler = await mods.change.changeSettingModule.createHandler();
  return handler.execute(args, context(sessionId), canUseTool as never);
}
async function view(args: Record<string, unknown> = {}) {
  const handler = await mods.view.viewSettingsModule.createHandler();
  return handler.execute(args, context(), canUseTool as never);
}
const settings = () => mods.config.getConfigService().getSettings();
const onDisk = async () => JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8'));

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'change-setting-'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dir);
  mods = await load();
  const service = mods.config.getConfigService() as unknown as { configPath: string; initialize: () => Promise<void> };
  service.configPath = path.join(dir, 'config.json');
  await service.initialize();
  events = [];
  mods.bridge.onRendererPush((channel, data) => { if (channel === 'settings:event') events.push(data); });
  mods.sync.installSettingsSync(mods.config.getConfigService());
  vi.clearAllMocks();
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('change_setting', () => {
  it('改主题：不弹卡、落盘、通知界面；撤销后恢复', async () => {
    await change({ key: 'ui.theme', value: 'light' });
    events.length = 0;
    const result = await change({ key: 'ui.theme', value: 'dark' });
    expect(result).toMatchObject({ ok: true, meta: { before: 'light', after: 'dark', changed: true } });
    expect(canUseTool).not.toHaveBeenCalled();
    expect((await onDisk()).ui.theme).toBe('dark');
    expect(events).toEqual([{ type: 'updated', changed: ['ui'] }]);

    expect(await change({ undo: true })).toMatchObject({ ok: true, meta: { after: 'light' } });
    expect((await onDisk()).ui.theme).toBe('light');
  });

  it('撤销按先后顺序一步步退；用户后来自己改过的不覆盖', async () => {
    await change({ key: 'ui.fontSize', value: 13 });
    await change({ key: 'ui.fontSize', value: 16 });
    expect(await change({ undo: true })).toMatchObject({ meta: { after: 13 } });
    await mods.config.getConfigService().updateSettings({ ui: { ...settings().ui, fontSize: 14 } });
    expect(await change({ undo: true })).toMatchObject({ ok: false, code: 'CHANGED_SINCE' });
    expect(settings().ui.fontSize).toBe(14);
  });

  it('不能撤销别的对话改的设置', async () => {
    await change({ key: 'ui.theme', value: 'light' }, 'other-chat');
    expect(await change({ undo: true })).toMatchObject({ ok: false, code: 'NOTHING_TO_UNDO' });
  });

  it.each([
    'permissions.permissionMode', 'permissions.allow', 'permissions', 'confirmationGate.policy', 'sanitization.mode',
    'workspace.pinnedDirectory', 'workspace.defaultOpenTarget', 'models.providers.openai.apiKey', 'models.providers.openai.baseUrl', 'cloud.endpoint', 'jev.openRouterConsent',
    'meeting.calendarReminder', 'pluginUi.thirdPartyEnabled', 'evaluation.feedbackHookCommand', 'budget.maxBudget',
    'privacy.usageDataEnabled', 'daemon.launchAtLogin', '__proto__', 'constructor', undefined,
  ])('名单外的 %s 一律拒绝，配置不变', async (key) => {
    const before = await onDisk();
    expect(await change({ key, value: 'bypassPermissions' })).toMatchObject({ ok: false, code: 'NOT_CHANGEABLE' });
    expect(await onDisk()).toEqual(before);
  });

  it.each([
    ['ui.theme', 'neon'], ['ui.theme', { $set: 1 }], ['ui.fontSize', 99], ['voice.vocabulary', ['x'.repeat(41)]],
    ['search.disabledSources', ['not-a-source']], ['models.default', 'openai/does-not-exist'],
    ['keybindings.session.new', 'Cmd+Shift'],
  ])('不合法的取值 %s=%j 被拒且不落盘', async (key, value) => {
    const before = await onDisk();
    expect(await change({ key, value })).toMatchObject({ ok: false, code: 'INVALID_VALUE' });
    expect(await onDisk()).toEqual(before);
  });

  it('搜索源不能全关', async () => {
    const all = ['firecrawl', 'cloud', 'perplexity', 'openai', 'exa', 'tavily', 'brave'];
    expect(await change({ key: 'search.disabledSources', value: all })).toMatchObject({ ok: false });
    expect(await change({ key: 'search.disabledSources', value: ['brave'] })).toMatchObject({ ok: true });
    expect(settings().search?.disabledSources).toEqual(['brave']);
  });

  it('快捷键：规范化写入、冲突时指出占用者、null 关闭、可撤销', async () => {
    expect(await change({ key: 'keybindings.session.new', value: 'shift+alt+j' })).toMatchObject({ ok: true, meta: { after: 'Alt+Shift+J' } });
    expect(await change({ key: 'keybindings.sessionSearch.open', value: 'Alt+Shift+J' }))
      .toMatchObject({ ok: false, error: expect.stringContaining('keybindings.session.new') });
    expect(await change({ key: 'keybindings.session.new', value: null })).toMatchObject({ ok: true, meta: { after: null } });
    expect(await change({ undo: true })).toMatchObject({ ok: true, meta: { after: 'Alt+Shift+J' } });
  });

  it('「双击 Cmd」这类默认快捷键关掉后能撤销回来', async () => {
    const key = 'keybindings.appshot.capture';
    const original = mods.list.findAgentSetting(key)?.read(settings());
    await change({ key, value: null });
    expect(await change({ undo: true })).toMatchObject({ ok: true, meta: { after: original } });
  });

  it('断句灵敏度同时写运行时真源，不只改界面那一格', async () => {
    await change({ key: 'voice.live.vadSensitivity', value: 'low' });
    expect(settings().voice?.turnDetection).toMatchObject({ type: 'server_vad', threshold: 0.7 });
    await change({ key: 'voice.live.interrupt', value: 'manual' });
    expect(settings().voice).toMatchObject({ turnDetection: null, live: { vadSensitivity: 'low', interrupt: 'manual' } });
  });

  it('改语速后刷新正在进行的通话', async () => {
    await change({ key: 'voice.live.speechRate', value: 'fast' });
    expect(state.refreshVoice).toHaveBeenCalledOnce();
  });

  it('无人值守、只读档、计划档下拒绝', async () => {
    const modes = mods.modes.getPermissionModeManager();
    for (const mode of ['readOnly', 'plan', 'dontAsk'] as const) {
      modes.setSessionMode(SESSION, mode);
      expect(await change({ key: 'ui.theme', value: 'light' }), mode).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
    }
    modes.setSessionMode(SESSION, 'default');
    modes.markUnattendedSession(SESSION);
    expect(await change({ key: 'ui.theme', value: 'light' })).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
  });
});

describe('默认生图/生视频模型', () => {
  it('只能选已接好的；改一项不动另一项；撤销回到内置默认', async () => {
    for (const name of ['ZHIPU_OFFICIAL_API_KEY', 'DASHSCOPE_API_KEY']) vi.stubEnv(name, '');
    expect(await change({ key: 'design.defaultImageModelId', value: 'cogview-4' })).toMatchObject({ ok: false, code: 'INVALID_VALUE' });
    vi.stubEnv('ZHIPU_OFFICIAL_API_KEY', 'test-key');
    vi.stubEnv('DASHSCOPE_API_KEY', 'test-key');
    expect(await change({ key: 'design.defaultVideoModelId', value: 'wanx2.1-i2v-turbo' })).toMatchObject({ ok: true });
    expect(await change({ key: 'design.defaultImageModelId', value: 'cogview-4' })).toMatchObject({ ok: true });
    expect((await onDisk()).design).toEqual({ defaultImageModelId: 'cogview-4', defaultVideoModelId: 'wanx2.1-i2v-turbo' });
    expect(events).toContainEqual({ type: 'updated', changed: ['design'] });
    expect(await change({ undo: true })).toMatchObject({ ok: true });
    expect((await onDisk()).design).toEqual({ defaultImageModelId: '', defaultVideoModelId: 'wanx2.1-i2v-turbo' });
  });
});

describe('撤销回到名单外的旧值', () => {
  it.each([
    ['design.defaultImageModelId', 'cogview-4', { design: { defaultImageModelId: 'custom-agnes:agnes-image' } }, 'custom-agnes:agnes-image'],
    ['design.defaultVideoModelId', 'wanx2.1-i2v-turbo', { design: { defaultVideoModelId: 'custom:my-video' } }, 'custom:my-video'],
    ['ui.fontSize', 13, { ui: { fontSize: 15 } }, 15],
    ['models.default', 'deepseek/ds-a', { models: { default: 'openai', defaultProvider: 'openai', providers: {
      openai: { enabled: false, model: 'gone' }, deepseek: { enabled: true, apiKey: 'k', model: 'ds-a', models: { 'ds-a': { enabled: true } } },
    } } }, 'openai/gone'],
  ])('%s', async (key, value, initial, before) => {
    for (const name of ['ZHIPU_OFFICIAL_API_KEY', 'DASHSCOPE_API_KEY']) vi.stubEnv(name, 'test-key');
    await mods.config.getConfigService().updateSettings(initial as never);
    expect(await change({ key, value })).toMatchObject({ ok: true, meta: { before, after: value } });
    // 名单外的值只能靠撤销回去，不能直接指定
    expect(await change({ key, value: before })).toMatchObject({ ok: false, code: 'INVALID_VALUE' });
    expect(await change({ undo: true })).toMatchObject({ ok: true, meta: { after: before } });
  });
});

describe('view_settings', () => {
  it.each([
    ['zh', zhSettings, '任务完成通知没有应用内开关', '仅 macOS 桌面版', '网页版不显示这一行'],
    ['en', enSettings, 'Task completion notifications have no in-app switch', 'macOS desktop only', 'The web version does not show this row'],
  ] as const)('%s task alerts match renderer labels and leave settings untouched', async (language, labels, fact, desktop, web) => {
    await mods.config.getConfigService().updateSettings({ ui: { ...settings().ui, language, theme: 'dark' } });
    const before = await onDisk();
    const write = vi.spyOn(mods.change.changeSettingModule, 'createHandler');
    events.length = 0;
    const { output } = await view() as { output: string };
    expect(output).toContain(`ui.language = "${language}"`);
    expect(output).toContain('ui.theme = "dark"');
    const shortcuts = mods.list.AGENT_SETTINGS.filter(({ key }) => key.startsWith('keybindings.'));
    expect(output).toContain(`Shortcuts: call view_settings with prefix "keybindings" (${shortcuts.length} keys).`);
    const [alerts, limit] = output.split('\n').slice(-2);
    expect(alerts).toContain(fact);
    expect(alerts).toContain(desktop);
    expect(alerts).toContain(web);
    const { title, openSettings } = labels.general.notifications;
    expect(alerts).toContain([labels.title, labels.tabs.general, title].join(' → '));
    if (language === 'zh') {
      expect(alerts).toContain(`通知已获授权时不显示「${openSettings}」按钮`);
      expect(alerts).toContain('系统设置 → 通知 → Agent Neo');
    } else {
      expect(alerts).toContain(`The “${openSettings}” button is hidden when notifications are allowed`);
      expect(alerts).toContain('System Settings → Notifications → Agent Neo');
    }
    expect(limit).toContain('current system notification status, cannot be read from chat');
    expect(limit).toContain('Do not name a Settings page or switch not shown here');
    expect(limit).toContain('Tell the user you cannot verify it');
    expect(await view({ prefix: 'ui.language' })).toMatchObject({ ok: true, output: expect.stringContaining(alerts) });
    expect(await view({ prefix: 'notifications' })).toMatchObject({
      ok: false, code: 'NOT_FOUND', error: expect.stringContaining(`${alerts}\n${limit}`),
    });
    expect(write).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(await onDisk()).toEqual(before);
  });

  it('列出的每一项都能用当前值原样写回，且不含密钥或名单外内容', async () => {
    const { output } = await view() as { output: string };
    expect(output).toContain('ui.theme = ');
    expect(output).not.toMatch(/apiKey|permission|baseUrl/i);
    for (const setting of mods.list.AGENT_SETTINGS.filter((item) => item.key !== 'models.default')) {
      expect(() => setting.plan(setting.read(settings()), settings()), setting.key).not.toThrow();
    }
  });

  it('文档列全了每个可改项', async () => {
    const doc = await fs.readFile('docs/api-reference/config-json.md', 'utf8');
    for (const { key } of mods.list.AGENT_SETTINGS) {
      expect(doc, key).toContain(key.startsWith('keybindings.') ? '`keybindings.<动作>`' : `\`${key}\``);
    }
  });
});

describe('直接编辑 config.json', () => {
  it('改好了：通知界面，并补跑通话刷新与记忆整理同步', async () => {
    const config = await onDisk();
    await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ ...config, ui: { ...config.ui, theme: 'high-contrast-dark' }, memory: { autoConsolidate: true } }));
    await mods.config.getConfigService().reloadFromDisk();
    expect(events).toEqual([{ type: 'updated', changed: expect.arrayContaining(['ui', 'memory']) }]);
    expect(state.refreshVoice).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(state.syncMemory).toHaveBeenCalledWith(true));
  });

  it('改坏了：界面收到问题提示，设置不变', async () => {
    await fs.writeFile(path.join(dir, 'config.json'), JSON.stringify({ ui: { theme: 7 } }));
    await mods.config.getConfigService().reloadFromDisk();
    expect(events).toEqual([{ type: 'file-problem', rejected: true, problems: [{ kind: 'type', path: 'ui.theme', expected: 'string', actual: 'number' }] }]);
    expect(state.refreshVoice).not.toHaveBeenCalled();
  });
});
