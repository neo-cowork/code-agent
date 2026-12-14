// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { submitNeoTagDraft } from '../../../src/renderer/components/features/chat/neoTagSubmit';
import { ProjectCollaborationPanel } from '../../../src/renderer/components/features/projectCollaboration/ProjectCollaborationPanel';
import { useNeoWorkCardStore } from '../../../src/renderer/stores/neoWorkCardStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const store = useNeoWorkCardStore.getState();
const sessions = useSessionStore.getState();
afterEach(() => {
  cleanup();
  useNeoWorkCardStore.setState(store);
  useSessionStore.setState(sessions);
});

describe('requested work-card file', () => {
  it('passes the inferred target with no consent from the shared helper', async () => {
    const runNeoTag = vi.fn();
    await submitNeoTagDraft({
      envelope: { content: '@neo Save the meeting decisions to decision-notes.txt.' },
      sourceConversationId: 'source',
      projectId: 'project',
      requesterUserId: 'local-user',
      runNeoTag,
    });
    expect(runNeoTag).toHaveBeenCalledWith(expect.objectContaining({
      fileOutput: { path: 'decision-notes.txt', allowWrite: false },
      revision: expect.objectContaining({ writeScope: expect.objectContaining({ mode: 'none', allowedPaths: [] }) }),
    }));

    await submitNeoTagDraft({
      envelope: { content: '@neo Save the meeting decisions to a file.' },
      sourceConversationId: 'source',
      projectId: 'project',
      requesterUserId: 'local-user',
      fileOutput: { path: 'decision-notes.txt', allowWrite: true },
      runNeoTag,
    });
    expect(runNeoTag).toHaveBeenLastCalledWith(expect.objectContaining({
      fileOutput: { path: 'decision-notes.txt', allowWrite: true },
    }));
  });

  it.each([false, true])('submits the Tasks form with consent = %s', async (allowWrite) => {
    const createAndRun = vi.fn().mockResolvedValue(undefined);
    useNeoWorkCardStore.setState({ createAndRun });
    useSessionStore.setState({
      createSession: vi.fn().mockResolvedValue({ id: 'source' }),
    });
    render(<ProjectCollaborationPanel projectId="project" projectWorkspacePath="/project" details={[]} />);
    fireEvent.click(screen.getByTestId('neo-new-work-card'));
    fireEvent.change(screen.getByTestId('neo-new-work-card-task'), {
      target: { value: 'Save the meeting decisions to decision-notes.txt.' },
    });
    const file = screen.getByDisplayValue('decision-notes.txt');
    const consent = screen.getByRole<HTMLInputElement>('checkbox', { name: /允许 Neo|Allow Neo/ });
    expect(consent.checked).toBe(false);

    if (allowWrite) {
      fireEvent.click(consent);
      fireEvent.change(file, { target: { value: 'decision-notes-edited.txt' } });
      expect(consent.checked).toBe(false);
      fireEvent.change(file, { target: { value: 'decision-notes.txt' } });
      fireEvent.click(consent);
    }
    fireEvent.click(screen.getByRole('button', { name: /开始执行|Start task/ }));
    await waitFor(() => expect(createAndRun).toHaveBeenCalledTimes(1));
    expect(createAndRun).toHaveBeenCalledWith(expect.objectContaining({
      fileOutput: { path: 'decision-notes.txt', allowWrite },
    }));
  });
});
