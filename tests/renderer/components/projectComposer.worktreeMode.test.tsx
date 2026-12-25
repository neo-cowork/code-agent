// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationEnvelope } from '../../../src/shared/contract/conversationEnvelope';
import type { Project } from '../../../src/shared/contract/project';

type Send = (envelope: ConversationEnvelope) => Promise<boolean>;

const mocks = vi.hoisted(() => ({
  onSend: vi.fn<Send>(),
  createSession: vi.fn().mockResolvedValue({ id: 'session-wt' }),
  addMessage: vi.fn(),
  switchSession: vi.fn(),
  setPendingProjectChatSeed: vi.fn(),
  invokeDomain: vi.fn(),
}));

vi.mock('../../../src/renderer/components/features/chat/ChatInput', () => ({
  ChatInput: ({ onSend }: { onSend: Send }) => {
    mocks.onSend.mockImplementation(onSend);
    return <div data-testid="stub-chat-input" />;
  },
}));
vi.mock('../../../src/renderer/components/features/chat/ChatInput/slashPickerModel', () => ({
  deriveSkillLibraryId: vi.fn(),
}));
vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: { getState: () => mocks },
}));
vi.mock('../../../src/renderer/stores/projectChatSeedStore', () => ({
  useProjectChatSeedStore: { getState: () => mocks },
}));
vi.mock('../../../src/renderer/stores/composerStore', () => ({
  useComposerStore: { getState: () => ({ activateScope: vi.fn() }) },
  spaceScopeKey: vi.fn(() => 'space:proj_1'),
}));
vi.mock('../../../src/renderer/stores/skillStore', () => ({ useSkillStore: { getState: () => ({ availableSkills: [] }) } }));
vi.mock('../../../src/renderer/services/invokeSkillIPC', () => ({ invokeSkillIPCOrThrow: vi.fn() }));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: (...args: unknown[]) => mocks.invokeDomain(...args) },
}));

import { ProjectComposer } from '../../../src/renderer/components/features/projectSpace/ProjectComposer';
import { useWorktreeStore } from '../../../src/renderer/stores/worktreeStore';

const demoProject: Project = {
  id: 'proj_1',
  name: 'Repo Space',
  workspacePath: '/tmp/repo',
  workspaceKey: 'repo',
  status: 'active',
  createdAt: 1000,
  updatedAt: 1000,
  archivedAt: null,
  spacePromotedAt: 1000,
  cloudProjectId: null,
  sourceRevision: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  act(() => {
    useWorktreeStore.setState({
      reposByProject: {},
      worktreesByProject: {},
      executionModeByProject: {},
      loadingByProject: {},
      diffByWorktreeId: {},
      diffLoadingId: null,
      busyWorktreeId: null,
      errorCode: null,
      error: null,
    });
  });
});

afterEach(cleanup);

describe('ProjectComposer execution mode selector', () => {
  it('stays hidden when the space has no git repository', async () => {
    mocks.invokeDomain.mockResolvedValue([
      {
        sourcePath: '/tmp/plain',
        repoRoot: null,
        isGitRepo: false,
        hasCommits: false,
        currentBranch: null,
        isDirty: false,
        name: 'plain',
      },
    ]);

    render(<ProjectComposer project={demoProject} />);
    await act(async () => {});

    expect(screen.queryByTestId('project-composer-execution-mode')).toBeNull();
  });

  it('shows execution mode selector for git spaces and passes executionMode=worktree to createSession', async () => {
    mocks.invokeDomain.mockImplementation(async (_domain: unknown, action: unknown) => {
      if (action === 'detectRepos') {
        return [{
          sourcePath: '/tmp/repo',
          repoRoot: '/tmp/repo',
          isGitRepo: true,
          hasCommits: true,
          currentBranch: 'main',
          isDirty: false,
          name: 'repo',
        }];
      }
      return [];
    });

    render(<ProjectComposer project={demoProject} />);

    expect(await screen.findByTestId('project-composer-execution-mode')).toBeTruthy();
    fireEvent.click(screen.getByTestId('project-composer-mode-worktree'));

    await act(async () => {
      await mocks.onSend({ content: 'Refactor landing hero' });
    });

    expect(mocks.createSession).toHaveBeenCalledWith(
      'Refactor landing hero',
      expect.objectContaining({
        projectId: 'proj_1',
        workingDirectory: '/tmp/repo',
        executionMode: 'worktree',
      }),
    );
  });
});
