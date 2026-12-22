// @vitest-environment jsdom
// 默认档「文件夹外先问我」在输入框档位菜单里的那行说明，必须和实际放行条件一致：
// 文件夹内改文件、安全的只读命令免问；其他命令只有能隔离、只影响工作文件夹、符合安全规则才免问，
// 不能隔离时先问；写到别处 / 删除 / 联网先问。不许再写成「运行命令直接做」这种任意命令都免问的承诺。
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { en } from '../../../src/renderer/i18n/en';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

vi.mock('../../../src/renderer/services/ipcService', () => {
  class DomainInvokeError extends Error {}
  return {
    default: { on: vi.fn().mockReturnValue(() => undefined) },
    invokeDomain: vi.fn(async () => ({ mode: 'default' })),
    DomainInvokeError,
  };
});

import { PermissionToggle } from '../../../src/renderer/components/features/chat/ChatInput/PermissionToggle';

const CASES = [
  {
    language: 'zh',
    bundle: zh,
    readOnlyClause: '安全的只读命令直接做',
    otherCommandsClause: '其他命令仅在能隔离、只影响这个文件夹且符合安全规则时直接做',
    noIsolationClause: '不能隔离时先问',
    askFirst: ['写到别处', '删除', '联网'],
    overpromise: /改文件、运行命令直接做/,
  },
  {
    language: 'en',
    bundle: en,
    readOnlyClause: 'safe read-only commands run without asking',
    otherCommandsClause: 'other commands do so only when isolated, limited to this folder and within safety rules',
    noIsolationClause: "ask when they can't be isolated",
    askFirst: ['writing elsewhere', 'deleting', 'network'],
    overpromise: /edits and commands run without asking/,
  },
] as const;

afterEach(cleanup);

describe.each(CASES)('default tier menu line ($language)', (c) => {
  it('keeps the same three conditions in the default settings description', () => {
    const { description } = c.bundle.settings.general.permissions.permissionModes.default;
    expect(description).toContain(c.language === 'zh'
      ? '运行安全的只读命令不打扰你。其他命令仅在能隔离、只影响这个文件夹且符合安全规则时直接做，不能隔离时先问你'
      : "runs safe read-only commands in the work folder without asking. Other commands run without asking only when they can be isolated, affect only this folder and pass the safety rules. If a command can't be isolated, Neo asks first");
  });

  it('shows the read-only, isolated-command and no-isolation conditions under the default tier title', async () => {
    useAppStore.setState({ language: c.language });
    useSessionStore.setState({ currentSessionId: 's1' });
    const modes = c.bundle.settings.general.permissions.permissionModes;
    render(<PermissionToggle />);
    fireEvent.click(screen.getByTitle(c.bundle.permissionTier.buttonTitle));

    const lineNode = await screen.findByText(modes.default.operationScope);
    const item = lineNode.closest('button')!;
    expect(item.textContent).toBe(modes.default.title + modes.default.operationScope);
    const line = lineNode.textContent!;

    expect(line).toContain(c.readOnlyClause);
    expect(line).toContain(c.otherCommandsClause);
    expect(line).toContain(c.noIsolationClause);
    // 只读命令和受隔离的其他命令是两类，各自成句，不合成一条
    expect(line.indexOf(c.readOnlyClause)).toBeLessThan(line.indexOf(c.otherCommandsClause));
    for (const action of c.askFirst) expect(line).toContain(action);
    expect(line).not.toMatch(c.overpromise);
  });
});
