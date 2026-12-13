import { describe, expect, it } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';

describe('plain Chinese settings copy', () => {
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
