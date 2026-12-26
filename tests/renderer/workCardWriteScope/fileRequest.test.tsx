// @vitest-environment jsdom
import * as projectClient from '../../../src/renderer/services/projectClient';
import { tagClient } from '../../../src/renderer/services/tagClient';
import { useNeoWorkCardContinuationSend } from '../../../src/renderer/components/features/chat/useNeoWorkCardContinuationSend';
import { ProjectCollaborationDetailPane } from '../../../src/renderer/components/features/projectCollaboration/ProjectCollaborationDetailPane';
import type { NeoWorkCardDetail, NeoWorkCardRevision } from '../../../src/shared/contract/tag';
import React from 'react';
import { act, renderHook, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { submitNeoTagDraft } from '../../../src/renderer/components/features/chat/neoTagSubmit';
import { ProjectCollaborationPanel } from '../../../src/renderer/components/features/projectCollaboration/ProjectCollaborationPanel';
import { useNeoWorkCardStore } from '../../../src/renderer/stores/neoWorkCardStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const store = useNeoWorkCardStore.getState();
const sessions = useSessionStore.getState();
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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

describe('file consent in the work card detail', () => {
  function setup() {
    const path = 'packing-list.md';
    const projectId = 'project-1';
    const requesterUserId = 'user-1';
    const revision: NeoWorkCardRevision = {
      id: 'requested', workCardId: 'card', revisionNumber: 1, intent: 'implement', taskSummary: 'Pack',
      readScope: {
        mode: 'selected_context', projectId, conversationIds: ['session-1'], messageIds: [],
        artifactIds: [], fileGlobs: [], memoryEntryIds: [], notes: [],
      },
      writeScope: {
        mode: 'none', projectId, allowedPaths: [], canCreateFiles: false, canModifyFiles: false,
        canWriteProjectMemory: false, externalDestinations: [], notes: [],
      },
      modelIntent: { mode: 'inherit_current' },
      memoryPlan: { mode: 'none', entries: [], notes: [] },
      expectedOutputs: [{ kind: 'artifact', title: path, projectRelativePath: path }],
      risks: [], assumptions: [], createdByUserId: requesterUserId, createdAt: 1,
    };
    const detail: NeoWorkCardDetail = {
      workCard: {
        id: 'card', projectId, requesterUserId, sourceConversationId: 'session-1', sourceTurnId: 'request',
        title: 'Pack', status: 'failed', blockedReason: 'WORK_CARD_FILE_NOT_AUTHORIZED',
        currentRevisionId: revision.id, approvedRevisionId: revision.id, createdAt: 1, updatedAt: 2,
      },
      currentRevision: revision, approvedRevision: revision, revisions: [revision],
      approvals: [], deltas: [], resultReviews: [], memoryCandidates: [],
    };
    const approved: NeoWorkCardRevision = {
      ...revision, id: 'allowed', revisionNumber: 2,
      writeScope: {
        ...revision.writeScope, mode: 'current_project', allowedPaths: [path], canCreateFiles: true, canModifyFiles: true,
        fileGrant: { absolutePath: '/project/' + path, projectRoot: '/project', requesterUserId },
      },
    };
    const granted = {
      ...detail, currentRevision: approved, approvedRevision: approved, revisions: [revision, approved],
      workCard: { ...detail.workCard, currentRevisionId: approved.id, approvedRevisionId: approved.id },
    };
    vi.spyOn(projectClient, 'getProjectDetail').mockResolvedValue({
      project: { id: 'project-1', name: 'Weekend', status: 'active', createdAt: 1, updatedAt: 1 },
      goals: [], roles: [], sources: [], sessionIds: [],
    });
    const grantFile = vi.spyOn(tagClient, 'grantFile').mockResolvedValue(granted);
    const continueAndRun = vi.fn().mockResolvedValue({ roundTurnId: 'round-two' });
    useNeoWorkCardStore.setState({ continueAndRun, detailsById: { card: detail } });
    const messages = { 'session-1': [
      { id: 'request', role: 'user' as const, content: 'Pack', timestamp: 1, metadata: { neoTag: { workCardId: 'card' } } },
      { id: 'reply', role: 'assistant' as const, content: 'Not saved.\n\n```markdown\n# Packing\n```', timestamp: 2 },
    ] };
    function Pane() {
      const current = useNeoWorkCardStore(state => state.detailsById.card);
      return <ProjectCollaborationDetailPane detail={current} onOpenConversation={vi.fn()} messagesByConversation={messages} />;
    }
    render(<Pane />);
    fireEvent.click(screen.getByTestId('neo-topic-detail-file-grant'));
    return { grantFile, continueAndRun, path };
  }

  it.each(['chat', 'inline'])('grants only on confirm and continues the original card via %s', async (entry) => {
    const { grantFile, continueAndRun, path } = setup();
    const confirm = await screen.findByTestId('neo-topic-detail-file-grant-confirm');
    expect(screen.getByTestId('neo-topic-detail-failed').textContent).toContain('Weekend');
    expect(screen.getByTestId('neo-topic-detail-failed').textContent).toContain(path);
    expect(await screen.findByRole('heading', { name: 'Packing' })).toBeTruthy();
    expect(grantFile).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByTestId('neo-topic-detail-failed')).toBeNull());
    expect(grantFile).toHaveBeenCalledWith({ workCardId: 'card', path });
    expect(continueAndRun).not.toHaveBeenCalled();
    if (entry === 'inline') {
      fireEvent.change(screen.getByTestId('neo-topic-detail-followup-input'), { target: { value: 'Save' } });
      fireEvent.click(screen.getByTestId('neo-topic-detail-followup-send'));
    } else {
      fireEvent.click(screen.getByTestId('neo-topic-detail-followup-chat'));
      useSessionStore.setState({ currentSessionId: 'session-1' });
      const { result } = renderHook(() => useNeoWorkCardContinuationSend(vi.fn()));
      await act(async () => { await result.current({ content: 'Save' }); });
    }
    expect(continueAndRun).toHaveBeenCalledWith(expect.objectContaining({
      workCardId: 'card', conversationId: 'session-1', userText: 'Save',
    }));
  });

  it('cancels without granting and keeps the action available after denial', async () => {
    const { grantFile, continueAndRun } = setup();
    fireEvent.click(await screen.findByTestId('neo-topic-detail-file-grant-cancel'));
    expect(grantFile).not.toHaveBeenCalled();
    grantFile.mockRejectedValueOnce(new Error('WORK_CARD_FILE_SCOPE_UNAVAILABLE'));
    fireEvent.click(screen.getByTestId('neo-topic-detail-file-grant'));
    fireEvent.click(await screen.findByTestId('neo-topic-detail-file-grant-confirm'));
    expect((await screen.findByRole('alert')).textContent).not.toContain('WORK_CARD');
    expect(continueAndRun).not.toHaveBeenCalled();
    expect(screen.getByTestId('neo-topic-detail-file-grant-cancel')).toBeTruthy();
  });
});
