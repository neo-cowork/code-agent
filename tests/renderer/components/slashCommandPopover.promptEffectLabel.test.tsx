// @vitest-environment jsdom
// N-FIX-UI-ENGLISH-JARGON-SWEEP-CHAT-MISC：斜杠菜单里文件式命令（.code-agent/commands/<name>.md）
// 选中行的效果标签走界面语言——无模板参数的命令在中文界面不再露出「预填 prompt」。
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

const appState = vi.hoisted(() => ({
  setShowSettings: vi.fn(),
  openSettingsTab: vi.fn(),
  setShowDAGPanel: vi.fn(),
  showDAGPanel: false,
  setShowWorkspace: vi.fn(),
  showWorkspace: false,
  setSidebarCollapsed: vi.fn(),
  sidebarCollapsed: false,
  contextHealth: null,
  modelConfig: { provider: 'test', model: 'test' },
  providerDisplayNames: {} as Record<string, string>,
}));
const sessionState = vi.hoisted(() => ({
  createSession: vi.fn(),
  clearCurrentSession: vi.fn(),
  archiveSession: vi.fn(),
  addMessage: vi.fn(),
  currentSessionId: 'session-1',
}));
const skillState = vi.hoisted(() => ({
  availableSkills: [],
  mountedSkills: [],
  fetchAvailableSkills: vi.fn(() => Promise.resolve()),
  fetchMountedSkills: vi.fn(() => Promise.resolve()),
  setCurrentSession: vi.fn(),
}));
const composerState = vi.hoisted(() => ({
  selectedSkillIds: [],
  selectedConnectorIds: [],
}));
const modeState = vi.hoisted(() => ({
  setEffortLevel: vi.fn(),
}));
const locale = vi.hoisted((): { language: 'zh' | 'en' } => ({ language: 'zh' }));

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign(() => appState, { getState: () => appState }),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: Object.assign(() => sessionState, { getState: () => sessionState }),
}));
vi.mock('../../../src/renderer/stores/skillStore', () => ({
  useSkillStore: Object.assign(
    (selector: (state: typeof skillState) => unknown) => selector(skillState),
    { getState: () => skillState },
  ),
}));
vi.mock('../../../src/renderer/stores/composerStore', () => ({
  useComposerStore: Object.assign(
    (selector: (state: typeof composerState) => unknown) => selector(composerState),
    { getState: () => composerState },
  ),
}));
vi.mock('../../../src/renderer/stores/modeStore', () => ({
  useModeStore: (selector: (state: typeof modeState) => unknown) => selector(modeState),
}));
vi.mock('../../../src/renderer/stores/statusStore', () => ({
  useStatusStore: { getState: () => ({ workingDirectory: '/tmp' }) },
}));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: locale.language === 'zh' ? zh : en, language: locale.language }) };
});
vi.mock('../../../src/renderer/hooks/useKeybindingsSettings', () => ({
  useKeybindingsSettings: () => ({ keybindings: {}, platform: 'mac' }),
}));
vi.mock('@shared/keybindings', () => ({
  formatShortcutForDisplay: vi.fn(),
  getKeybindingAccelerator: vi.fn(() => undefined),
}));
vi.mock('@shared/commands', () => ({
  initializeCommands: vi.fn(),
  getCommandRegistry: () => ({ list: () => [] }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  invoke: vi.fn(() => Promise.resolve()),
  invokeDomain: vi.fn(() => Promise.resolve()),
  unsafeInvoke: vi.fn(() => new Promise(() => {})),
}));

import { SlashCommandPopover, type SlashCommand } from '../../../src/renderer/components/features/chat/ChatInput/SlashCommandPopover';
import { unsafeInvoke } from '../../../src/renderer/services/ipcService';
import { COMMAND_CHANNELS } from '../../../src/shared/ipc/channels';

/** 主机侧 command:prompt:list 的返回形状：无模板参数的 weekly-recap 与带 $ARGUMENTS 的 handoff-notes。 */
const PROMPT_COMMANDS = [
  { name: 'weekly-recap', description: '根据本周交接笔记写一份回顾', source: 'file', scope: 'project', hints: [] },
  { name: 'personal-recap', description: 'Prepare a recap', source: 'file', scope: 'user', hints: [] },
  { name: 'handoff-notes', description: '按主题整理交接笔记', source: 'file', scope: 'project', hints: ['$ARGUMENTS'] },
];

function renderMenu(filter: string, onSelect: (command: SlashCommand) => void = vi.fn()) {
  vi.mocked(unsafeInvoke).mockImplementation(((channel: string, ..._args: unknown[]) => (
    channel === COMMAND_CHANNELS.PROMPT_LIST ? Promise.resolve(PROMPT_COMMANDS) : new Promise<never>(() => {})
  )) as typeof unsafeInvoke);
  return render(
    <SlashCommandPopover
      isOpen
      filter={filter}
      agents={[]}
      skillRecommendations={[]}
      capabilityItems={[]}
      capabilitySuggestions={[]}
      onClose={vi.fn()}
      onSelect={onSelect}
    />,
  );
}

async function selectedRow(id: string): Promise<HTMLElement> {
  let row: HTMLElement | null = null;
  await waitFor(() => {
    row = document.querySelector<HTMLElement>(`[data-slash-command-id="${id}"]`);
    expect(row).not.toBeNull();
  });
  expect(row!.getAttribute('data-selected')).toBe('true');
  return row!;
}

beforeEach(() => {
  locale.language = 'zh';
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(cleanup);

describe('SlashCommandPopover 文件式命令选中行的效果标签', () => {
  it.each([
    ['zh', '填入输入框', '预填 prompt', '项目命令 · 无参数', 'Project command'],
    ['en', 'Prefill prompt', '填入输入框', 'Project command · No args', '项目命令'],
  ] as const)('无模板参数的命令在 %s 界面显示 %s', async (language, label, otherLanguageLabel, source, otherSource) => {
    locale.language = language;
    renderMenu('weekly-recap');

    const row = await selectedRow('prompt:weekly-recap');
    const effectLabel = row.querySelector('.text-zinc-600')?.textContent ?? '';
    expect(effectLabel).toBe(label);
    expect(row.textContent).not.toContain(otherLanguageLabel);
    expect(row.textContent).toContain(source);
    expect(row.textContent).not.toContain(otherSource);
  });

  it.each([
    ['zh', '预填后补参数'],
    ['en', 'Prefill, then add args'],
  ] as const)('带模板参数的命令仍显示单独的参数提示（%s）', async (language, label) => {
    locale.language = language;
    renderMenu('handoff-notes');

    const row = await selectedRow('prompt:handoff-notes');
    expect(row.querySelector('.text-zinc-600')?.textContent).toBe(label);
  });

  it.each([
    ['zh', '个人命令 · 无参数'],
    ['en', 'User command · No args'],
  ] as const)('localizes the user command source in %s', async (language, source) => {
    locale.language = language;
    renderMenu('personal-recap');

    expect((await selectedRow('prompt:personal-recap')).textContent).toContain(source);
  });

  it('选中无参数命令时交给输入框处理的是「填入」类候选', async () => {
    const onSelect = vi.fn();
    renderMenu('weekly-recap', onSelect);

    fireEvent.click(await selectedRow('prompt:weekly-recap'));

    await waitFor(() => expect(onSelect).toHaveBeenCalledTimes(1));
    expect(onSelect.mock.calls[0][0]).toMatchObject({
      id: 'prompt:weekly-recap',
      actionKind: 'prefill-prompt',
      promptName: 'weekly-recap',
      promptHints: [],
      effectLabel: '填入输入框',
    });
  });
});
