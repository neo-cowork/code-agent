// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NewSessionWelcome } from '../../../src/renderer/components/features/chat/NewSessionWelcome';
import * as libraryClient from '../../../src/renderer/services/libraryClient';
import { languages } from '../../../src/renderer/i18n';
import type { SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { deriveSessionWorkbenchSnapshot } from '../../../src/shared/contract/sessionWorkspace';

describe('NewSessionWelcome workspace locale', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useAppStore.setState({ language: 'zh' });
  });

  it.each([
    ['en', 'Inherited: Workspace', 'Just type what you want to do.'],
    ['zh', '继承：工作区', '直接输入你想完成的事。'],
  ] as const)('shows the inherited workspace in %s', async (language, inheritedLine, subtitle) => {
    useAppStore.setState({ language });
    const workingDirectory = '/tmp/demo';
    const workbenchSnapshot = deriveSessionWorkbenchSnapshot([], { workingDirectory, locale: language });

    const { container } = render(
      <NewSessionWelcome
        onFillDraft={vi.fn()}
        onSend={vi.fn()}
        workingDirectory={workingDirectory}
        workbenchSnapshot={workbenchSnapshot}
      />,
    );

    expect(await screen.findByText(inheritedLine)).toBeTruthy();
    expect(screen.getByText(subtitle)).toBeTruthy();
    expect(screen.queryByText(languages[language].chat.welcomeSubtitle)).toBeNull();
    expect(screen.queryByText(languages[language].chat.suggestions.weeklyReport.title)).toBeNull();
    if (language === 'en') {
      expect(container.textContent).not.toMatch(/[一-鿿]/);
    }
  });
  it.each([
    ['en', 'Just type what you want to do.'],
    ['zh', '直接输入你想完成的事。'],
  ] as const)('points a new session with a pinned item to direct input in %s', async (language, subtitle) => {
    useAppStore.setState({ language });
    const session = {
      id: 'meeting-session',
      title: '新对话',
      messageCount: 0,
    } as SessionWithMeta;
    vi.spyOn(libraryClient, 'getSessionPin').mockResolvedValue({
      sessionId: session.id,
      itemIds: ['meeting-notes'],
      addedAt: 1,
    });
    vi.spyOn(libraryClient, 'listLibraryItems').mockResolvedValue([{
      id: 'meeting-notes',
      projectId: null,
      title: 'Meeting notes',
      kind: 'upload',
      pathOrUri: '/tmp/meeting-notes.md',
      tags: [],
      createdAt: 1,
      updatedAt: 1,
    }]);

    render(<NewSessionWelcome onFillDraft={vi.fn()} onSend={vi.fn()} session={session} />);

    const { chat } = languages[language];
    expect(screen.getByText(chat.welcomeSubtitle)).toBeTruthy();
    expect(await screen.findByText(subtitle)).toBeTruthy();
    expect(screen.queryByText(chat.welcomeSubtitle)).toBeNull();
    expect(screen.queryByText(chat.suggestions.weeklyReport.title)).toBeNull();
  });
});
