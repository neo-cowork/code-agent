import { describe, expect, it } from 'vitest';
import { doctorCopy } from '../../../src/host/diagnostics/i18n/doctorCopy';
import { hookFailures } from '../../../src/renderer/i18n/hookFailures';
import { searchSettings } from '../../../src/renderer/utils/settingsIndex';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

describe('plain Chinese settings copy', () => {
  it('keeps English tab names out of settings prose except keyboard shortcuts', () => {
    function check(value: unknown, path: string) {
      if (typeof value === 'string') {
        expect(value, path).not.toMatch(/(?<!\+)\btabs?\b/i);
      } else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) check(child, `${path}.${key}`);
      }
    }
    check(zh.settings, 'settings');
  });

  it('uses 自动规则 across settings, failure messages and diagnostics', () => {
    const { tabs, searchIndex, hooks, conversation, providerDoctor } = zh.settings;
    const doctor = doctorCopy('zh');
    expect(tabs.hooks).toBe('自动规则');
    expect(hooks.title).toBe(tabs.hooks);
    expect(doctor.hooks.loaded(2)).toBe('2 条自动规则已加载');
    expect([
      tabs.hooks, searchIndex.hookConfig, conversation.description, conversation.info,
      hooks.title, hooks.descriptionPrefix, hooks.emptyEnabled, hooks.forbidden, hooks.loadFailed,
      ...Object.values(hookFailures.zh),
      providerDoctor.categoryLabels.hooks, providerDoctor.fixLabels['open-hooks-settings'],
      doctor.names.hooksConfig, doctor.names.hooksConfigOf('global'), doctor.names.hooksConfigOf('project'),
      doctor.hooks.loaded(2), doctor.hooks.noHooks,
    ].join('\n')).not.toMatch(/hook|钩子/i);
  });

  it('points each global failure to the current advanced settings entry', () => {
    const { tabGroups, tabs } = zh.settings;
    const { accessGlobal, reviewGlobal, checkGlobal } = hookFailures.zh;
    for (const message of [accessGlobal, reviewGlobal, checkGlobal]) {
      expect(message).toContain(`「设置 → ${tabGroups.advanced} → ${tabs.hooks}」`);
    }
  });

  it.each(['hook', zh.settings.tabs.hooks])('finds the rule settings for %s', query => {
    expect(searchSettings(query)).toContainEqual(expect.objectContaining({ tab: 'hooks', labelKey: 'hookConfig' }));
  });

  it('uses user-facing workspace labels without cwd, working dir, or IPC terms', () => {
    const workspace = zh.settings.workspace;
    expect(workspace.summary).toMatchObject({
      currentCwd: '当前工作文件夹',
      defaultOpenTargetCaption: '启动时如何选择工作文件夹',
      localBridge: '本地连接状态',
      localBridgeIpcCaption: '桌面版与本机服务的连接状态',
    });
    expect([
      workspace.description,
      workspace.openTargets.askEachTime.hint,
      ...Object.values(workspace.summary),
      workspace.defaultOpenTarget.description,
      workspace.localBridgeNotice,
    ].join('\n')).not.toMatch(/\bcwd\b|working dir|IPC 通道|IPC 服务|renderer\s*↔\s*main/i);
  });

  it('keeps the English workspace strings unchanged', () => {
    const workspace = en.settings.workspace;
    expect(workspace.summary).toMatchObject({
      currentCwd: 'Current cwd',
      defaultOpenTargetCaption: 'How startup chooses the working dir',
      localBridgeIpcCaption: 'In-app IPC channel (renderer ↔ main)',
    });
    expect(workspace.defaultOpenTarget.description)
      .toBe('Which directory the agent uses as the working dir at startup.');
  });

  it('describes personalization without frontmatter', () => {
    expect(zh.expert.roleDetail.definitionDescription)
      .toBe('直接编辑专家的人设；保存只会替换正文，不会改动名称、图标等其它设置。');
    expect(zh.expert.roleDetail.definitionDescription).not.toContain('frontmatter');
  });
});
