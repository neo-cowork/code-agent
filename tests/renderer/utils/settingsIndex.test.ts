import { describe, expect, it } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { SETTINGS_INDEX, searchSettings } from '../../../src/renderer/utils/settingsIndex';
import {
  CAPABILITY_HUB_TAB_BY_SETTINGS_TAB,
  SETTINGS_TAB_IDS,
  resolveSettingsDeepLink,
  type SettingsTab,
} from '../../../src/renderer/utils/settingsTabs';
import { buildSettingsTabs } from '../../../src/renderer/components/features/settings/SettingsModal';

const zhSearchIndex = zh.settings.searchIndex as Record<string, string>;
const enSearchIndex = en.settings.searchIndex as Record<string, string>;

describe('settings search index', () => {
  it('binds every entry labelKey to zh/en i18n search labels', () => {
    expect(Object.keys(zh.settings.searchIndex)).toHaveLength(SETTINGS_INDEX.length);
    expect(Object.keys(en.settings.searchIndex)).toHaveLength(SETTINGS_INDEX.length);

    for (const entry of SETTINGS_INDEX) {
      expect(zhSearchIndex[entry.labelKey]).toBeTruthy();
      expect(enSearchIndex[entry.labelKey]).toBeTruthy();
    }
  });

  it('会前提醒能被搜到（真机反馈：入口太深、搜不到）', () => {
    for (const q of ['会前提醒', '日历', '会议提醒', 'meeting reminder']) {
      expect(searchSettings(q).map((entry) => entry.labelKey), q).toContain('meetingCalendarReminder');
    }
    expect(SETTINGS_INDEX.find((e) => e.labelKey === 'meetingCalendarReminder')?.tab).toBe('openchronicle');
  });

  it('covers conversation settings', () => {
    expect(searchSettings(zh.settings.searchIndex.modelRoutingStrategy).map((entry) => entry.tab)).toContain('conversation');
    expect(searchSettings(en.settings.searchIndex.modelRoutingStrategy).map((entry) => entry.tab)).toContain('conversation');
  });

  it('routes browser settings to workspace settings', () => {
    expect(searchSettings(zh.settings.searchIndex.browserToolMode).map((entry) => entry.tab)).toContain('workspace');
    expect(searchSettings(en.settings.searchIndex.browserToolMode).map((entry) => entry.tab)).toContain('workspace');
  });

  it('routes prompt management searches to persona settings', () => {
    expect(searchSettings(zh.settings.searchIndex.promptManager).map((entry) => entry.tab)).toContain('soul');
    expect(searchSettings(en.settings.searchIndex.promptManager).map((entry) => entry.tab)).toContain('soul');
  });

  it('covers plugin management settings for admins', () => {
    expect(searchSettings(zh.settings.searchIndex.pluginMarketplace, { isAdmin: true }).map((entry) => entry.tab)).toContain('plugins');
    expect(searchSettings(zh.settings.searchIndex.pluginVisibility, { isAdmin: true }).map((entry) => entry.tab)).toContain('plugins');
  });

  it('routes config scope searches to workspace settings', () => {
    expect(searchSettings('config scope').map((entry) => entry.tab)).toContain('workspace');
    expect(searchSettings(zh.settings.searchIndex.configScope).map((entry) => entry.tab)).toContain('workspace');
  });

  it('管理面重构后旧管理 tab 不再被搜索索引覆盖（2026-07 方案 9C）', () => {
    expect(searchSettings('user management', { isAdmin: true })).toHaveLength(0);
    expect(searchSettings('invite', { isAdmin: true })).toHaveLength(0);
    expect(searchSettings('control plane', { isAdmin: true })).toHaveLength(0);
    expect(searchSettings('capability center', { isAdmin: true })).toHaveLength(0);
  });

  it('routes regular-user plugin searches to the hub while keeping marketplace source management hidden', () => {
    expect(searchSettings(zh.settings.searchIndex.pluginMarketplace).map((entry) => entry.tab)).toContain('plugins');
    expect(searchSettings(zh.settings.searchIndex.pluginVisibility).map((entry) => entry.tab)).toContain('plugins');
    expect(searchSettings(zh.settings.searchIndex.marketplaceSource).map((entry) => entry.labelKey))
      .not.toContain('marketplaceSource');
    expect(searchSettings(zh.settings.searchIndex.marketplaceSource, { isAdmin: true }).map((entry) => entry.labelKey))
      .toContain('marketplaceSource');
    expect(searchSettings(zh.settings.searchIndex.hookConfig).map((entry) => entry.tab)).toContain('hooks');
  });

  it('keeps personal settings searchable for non-admin users', () => {
    expect(searchSettings(zh.settings.tabs.model).map((entry) => entry.tab)).toContain('model');
    expect(searchSettings(zh.settings.tabs.mcp).map((entry) => entry.tab)).toContain('mcp');
    expect(searchSettings(zh.settings.tabs.skills).map((entry) => entry.tab)).toContain('skills');
    expect(searchSettings(zh.settings.tabs.channels).map((entry) => entry.tab)).toContain('channels');
    expect(searchSettings(zh.settings.tabs.memory).map((entry) => entry.tab)).toContain('memory');
    expect(searchSettings(zh.settings.tabs.automation).map((entry) => entry.tab)).toContain('automation');
    expect(searchSettings(zh.settings.tabs.workspace).map((entry) => entry.tab)).toContain('workspace');
    expect(searchSettings(en.settings.tabs.workspace).map((entry) => entry.tab)).toContain('workspace');
  });

  it('filters voice-input search entries with the same capability predicate as the sidebar', () => {
    const query = zh.settings.searchIndex.voiceInput;
    expect(searchSettings(query, { installedCapabilities: new Set() }).map((entry) => entry.tab))
      .not.toContain('voiceInput');
    expect(searchSettings(query, {
      installedCapabilities: new Set(['builtin.voice-input']),
    }).map((entry) => entry.tab)).toContain('voiceInput');
  });

  it('filters voice model sections for the four installation states', () => {
    const realtime = zh.settings.searchIndex.voiceConversationModel;
    const asr = zh.settings.searchIndex.whisperModel;
    expect(searchSettings(realtime, { installedCapabilities: new Set() })).toHaveLength(0);
    expect(searchSettings(asr, { installedCapabilities: new Set() })).toHaveLength(0);
    expect(searchSettings(realtime, { installedCapabilities: new Set(['builtin.voice-input']) })).toHaveLength(0);
    expect(searchSettings(asr, { installedCapabilities: new Set(['builtin.voice-input']) }).map((entry) => entry.labelKey))
      .toContain('whisperModel');
    expect(searchSettings(realtime, { installedCapabilities: new Set(['builtin.voice-live']) }).map((entry) => entry.labelKey))
      .toContain('voiceConversationModel');
    expect(searchSettings(asr, { installedCapabilities: new Set(['builtin.voice-live']) })).toHaveLength(0);
  });

  it('finds the OS sandbox and keeps existing permission mode searches', () => {
    for (const query of ['沙箱', '隔离保护', 'sandbox', 'os sandbox']) {
      expect(searchSettings(query), query).toContainEqual(expect.objectContaining({ tab: 'general', labelKey: 'osSandbox' }));
    }
    for (const query of ['完全访问权限', '每次先问我', 'permission', 'bypassPermissions']) {
      expect(searchSettings(query)).toContainEqual(expect.objectContaining({ tab: 'general', labelKey: 'permissionMode' }));
    }
  });

  it('finds the renamed Chinese settings while keeping their old English keywords', () => {
    const cases = [
      { labelKey: 'currentWorkingDirectory', queries: ['当前工作文件夹', '工作文件夹', 'cwd', 'working directory'] },
      { labelKey: 'localBridge', queries: ['本地连接状态', '本机服务', 'bridge', 'ipc'] },
      { labelKey: 'promptManager', queries: ['个性化', '人设正文', 'prompt manager', 'persona'] },
      { labelKey: 'mcpServers', queries: ['连接器', '外部工具', 'mcp', 'server'] },
      { labelKey: 'mcpOAuth', queries: ['授权', '登录', 'mcp oauth', 'authorization'] },
    ] as const;

    for (const { labelKey, queries } of cases) {
      for (const query of queries) {
        expect(searchSettings(query).map((entry) => entry.labelKey), query).toContain(labelKey);
      }
    }
  });

  it('covers permission/privacy boundary search terms', () => {
    expect(searchSettings(zh.settings.searchIndex.voiceTranscription).map((entry) => entry.tab)).toContain('privacy');
    expect(searchSettings(zh.settings.searchIndex.diagnosticBundle).map((entry) => entry.tab)).toContain('privacy');
    expect(searchSettings('channel token').map((entry) => entry.tab)).toContain('channels');
    expect(searchSettings('MCP OAuth').map((entry) => entry.tab)).toContain('mcp');
    expect(searchSettings('browser relay').map((entry) => entry.tab)).toContain('privacy');
    expect(searchSettings(zh.settings.searchIndex.pluginPermissions, { isAdmin: true }).map((entry) => entry.tab)).toContain('plugins');
    expect(searchSettings('progress spam').map((entry) => entry.tab)).toContain('channels');
  });

  it('finds the external-import page when a source is detected', () => {
    for (const q of ['导入', 'import', '保持聊天同步']) {
      expect(searchSettings(q, { externalImportAvailable: true }).map((entry) => entry.tab)).toContain('external-import');
    }
  });

  it('hides the external-import entry when no source is detected or the flag is omitted', () => {
    for (const q of ['导入', 'import', '保持聊天同步']) {
      expect(searchSettings(q, { externalImportAvailable: false }).map((entry) => entry.tab)).not.toContain('external-import');
      expect(searchSettings(q).map((entry) => entry.tab)).not.toContain('external-import');
    }
  });

  it('finds manualDesktopActivity via audio/record/transcription/microphone keywords', () => {
    for (const q of ['audio', 'record', 'recording', 'transcription', 'microphone', '录音', '音频', '转写', '麦克风']) {
      expect(searchSettings(q).map((entry) => entry.labelKey)).toContain('manualDesktopActivity');
    }
  });

  it('only references registered settings tabs', () => {
    const registered = new Set<string>(SETTINGS_TAB_IDS);
    for (const entry of SETTINGS_INDEX) {
      expect(registered.has(entry.tab)).toBe(true);
    }
  });

  it('returns tab appshots for 应用截图, 截图, App snapshots, and appshots', () => {
    for (const query of ['应用截图', '截图', 'App snapshots', 'appshots']) {
      expect(searchSettings(query).map((entry) => entry.tab)).toContain('appshots');
    }
  });

  it('has at least one search entry for every tab in SETTINGS_TAB_IDS except those exempted via CAPABILITY_HUB_TAB_BY_SETTINGS_TAB', () => {
    const exemptedTabs = new Set(Object.keys(CAPABILITY_HUB_TAB_BY_SETTINGS_TAB) as SettingsTab[]);
    const indexedTabs = new Set(SETTINGS_INDEX.map((entry) => entry.tab));
    for (const tab of SETTINGS_TAB_IDS) {
      if (exemptedTabs.has(tab)) continue;
      expect(indexedTabs.has(tab)).toBe(true);
    }
  });
});

describe('settings search only offers tabs the settings page actually shows', () => {
  // 搜索可见性 = 侧栏可见性：visibleTabs 直接取自 buildSettingsTabs 的输出，
  // web 壳（无屏幕记忆/更新 tab）与桌面壳各构造一份。
  const webVisibleTabs = new Set(
    buildSettingsTabs({ t: zh, showScreenMemoryTab: false, showUpdateTab: false, hasOptionalUpdate: false })
      .map((tab) => tab.id),
  );
  const desktopVisibleTabs = new Set(
    buildSettingsTabs({ t: zh, showScreenMemoryTab: true, showUpdateTab: true, hasOptionalUpdate: false })
      .map((tab) => tab.id),
  );

  it('构造出的可见集合符合两种壳的侧栏真实形态', () => {
    expect(webVisibleTabs.has('openchronicle')).toBe(false);
    expect(webVisibleTabs.has('update')).toBe(false);
    expect(desktopVisibleTabs.has('openchronicle')).toBe(true);
    expect(desktopVisibleTabs.has('update')).toBe(true);
  });

  it('web 壳下搜不到屏幕记忆与更新条目（含 openchronicle 的全部子项）', () => {
    for (const q of [
      '屏幕记忆', '会前提醒', '桌面活动', 'screen memory', 'meeting reminder', 'calendar',
      '检查更新', '版本更新', 'check for updates', 'version update',
    ]) {
      const tabs = searchSettings(q, { visibleTabs: webVisibleTabs }).map((entry) => entry.tab);
      expect(tabs, q).not.toContain('openchronicle');
      expect(tabs, q).not.toContain('update');
    }
  });

  it('桌面壳下仍能搜到屏幕记忆与更新条目', () => {
    expect(searchSettings('屏幕记忆', { visibleTabs: desktopVisibleTabs }).map((entry) => entry.tab))
      .toContain('openchronicle');
    expect(searchSettings('会前提醒', { visibleTabs: desktopVisibleTabs }).map((entry) => entry.labelKey))
      .toContain('meetingCalendarReminder');
    expect(searchSettings('检查更新', { visibleTabs: desktopVisibleTabs }).map((entry) => entry.tab))
      .toContain('update');
    expect(searchSettings('版本更新', { visibleTabs: desktopVisibleTabs }).map((entry) => entry.labelKey))
      .toContain('versionUpdate');
  });

  it('搜索结果里每个 tab 都在当前可见集合内，或落点在设置页外（全量 zh/en 标签遍历）', () => {
    const queries = new Set<string>();
    for (const entry of SETTINGS_INDEX) {
      for (const label of [zhSearchIndex[entry.labelKey], enSearchIndex[entry.labelKey]]) {
        if (label) queries.add(label);
      }
    }
    for (const q of queries) {
      for (const result of searchSettings(q, { visibleTabs: webVisibleTabs })) {
        const opensOutsideSettings = resolveSettingsDeepLink(result.tab).kind !== 'settings';
        expect(
          opensOutsideSettings || webVisibleTabs.has(result.tab),
          `查询「${q}」返回了当前不可见 tab「${result.tab}」`,
        ).toBe(true);
      }
    }
  });

  it('落点在设置页外的条目不受 visibleTabs 影响（自动化 / 能力中心各 tab）', () => {
    // automation → cronCenter，skills/mcp/plugins → 能力中心：这些 tab 不在侧栏列表里，
    // 但搜索保持原行为（点击经 resolveSettingsDeepLink 落到页外）。
    for (const tab of ['automation', 'skills', 'mcp', 'plugins'] as const) {
      expect(resolveSettingsDeepLink(tab).kind, tab).not.toBe('settings');
    }
    expect(searchSettings(zh.settings.searchIndex.scheduledTasks, { visibleTabs: webVisibleTabs })
      .map((entry) => entry.tab)).toContain('automation');
    expect(searchSettings(zh.settings.searchIndex.skillLibraryManagement, { visibleTabs: webVisibleTabs })
      .map((entry) => entry.tab)).toContain('skills');
    expect(searchSettings(zh.settings.searchIndex.mcpServers, { visibleTabs: webVisibleTabs })
      .map((entry) => entry.tab)).toContain('mcp');
    expect(searchSettings(zh.settings.searchIndex.pluginMarketplace, { visibleTabs: webVisibleTabs })
      .map((entry) => entry.tab)).toContain('plugins');
  });
});
