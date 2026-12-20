// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { NewSessionWelcome } from '../../../src/renderer/components/features/chat/NewSessionWelcome';
import { getProjectDetail } from '../../../src/renderer/services/projectClient';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import type { SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { UNSORTED_PROJECT_ID } from '../../../src/shared/contract/project';

vi.mock('../../../src/renderer/services/projectClient', () => ({ getProjectDetail: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  useAppStore.setState({ language: 'zh' });
});

function welcome(language: 'en' | 'zh', projectId?: string) {
  useAppStore.setState({ language });
  const session = { id: 'session', title: '新对话', messageCount: 0, projectId } as SessionWithMeta;
  return render(
    <NewSessionWelcome session={session} workingDirectory="/x/tmp" onSend={() => {}} onFillDraft={() => {}} />,
  );
}

it.each([
  ['en', 'Project session · Spring Book Club'],
  ['zh', '项目会话 · Spring Book Club'],
] as const)('3(a) %s shows %s without flashing tmp', async (language, label) => {
  type Detail = Awaited<ReturnType<typeof getProjectDetail>>;
  let resolve!: (detail: Detail) => void;
  vi.mocked(getProjectDetail).mockReturnValueOnce(new Promise<Detail>(done => { resolve = done; }));
  const { container } = welcome(language, 'club');
  expect(container.textContent).not.toContain('tmp');
  expect(screen.queryByText(/Project session ·|项目会话 ·/)).toBeNull();
  expect(getProjectDetail).toHaveBeenCalledWith('club');
  resolve({ project: { id: 'club', name: 'Spring Book Club' } } as Detail);
  expect(await screen.findByText(label)).toBeTruthy();
  expect(container.textContent).not.toContain('tmp');
});

it.each([undefined, UNSORTED_PROJECT_ID])('3(b) shows folder without a named project (%s)', projectId => {
  welcome('en', projectId);
  expect(screen.getByText('Project session · tmp')).toBeTruthy();
  expect(getProjectDetail).not.toHaveBeenCalled();
});

it('3(c) falls back to the folder after a lookup error', async () => {
  vi.mocked(getProjectDetail).mockRejectedValueOnce(new Error('project unavailable'));
  welcome('en', 'club');
  expect(screen.queryByText('Project session · tmp')).toBeNull();
  expect(await screen.findByText('Project session · tmp')).toBeTruthy();
});
