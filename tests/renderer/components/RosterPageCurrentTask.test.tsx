// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { ExpertRosterActivity, ExpertRosterChat } from '../../../src/shared/contract/expertThread';
import type { RolePanelEntry } from '../../../src/shared/contract/roleAssets';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { RosterPage } from '../../../src/renderer/components/features/expert/RosterPage';
import { composerDraftStorageKey, writeComposerDraft } from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useBackgroundTaskStore } from '../../../src/renderer/stores/backgroundTaskStore';
import { useRoleLabelsStore } from '../../../src/renderer/stores/roleLabelsStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useTaskStore, type SessionStatus } from '../../../src/renderer/stores/taskStore';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('../../../src/renderer/services/ipcService', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../src/renderer/services/ipcService')>();
  const service = { ...original.default, invokeDomain: invoke };
  return { ...original, default: service, ipcService: service, invokeDomain: invoke };
});

const role = (roleId: string, displayName: string): RolePanelEntry => (
  { roleId, displayName, source: 'user', description: 'Research', memoryCount: 0, lastWork: null }
);
const chat = (sessionId: string, title: string, overrides: Partial<ExpertRosterChat> = {}): ExpertRosterChat => (
  { sessionId, title, workspace: 'Alpha', updatedAt: 100, kind: 'home', busy: false, waiting: false, ...overrides }
);

function setup(entries: RolePanelEntry[], read: (payload?: { draftSessionIds?: string[] }) => ExpertRosterActivity) {
  useAppStore.setState({ language: 'en' });
  invoke.mockImplementation(async (domain, action, payload) => {
    if (domain === IPC_DOMAINS.ROLES && action === 'list') return entries;
    if (domain === IPC_DOMAINS.SESSION && action === 'expertRosterActivity') return read(payload);
    return null;
  });
}

afterEach(() => {
  cleanup();
  invoke.mockReset();
  localStorage.clear();
  useRoleLabelsStore.setState(useRoleLabelsStore.getInitialState());
  useSessionStore.setState(useSessionStore.getInitialState());
  useBackgroundTaskStore.setState(useBackgroundTaskStore.getInitialState());
  useTaskStore.setState(useTaskStore.getInitialState());
});

describe('RosterPage: what each expert is working on', () => {
  it('names the current task under two default-named main chats in the same workspace, and only while they are active', async () => {
    setup([role('notes', 'Jiyan'), role('product', 'Muzhi'), role('idle', 'Zhiwei')], () => ({
      notes: [chat('s-notes', 'Jiyan', { busy: true, waiting: true, currentTask: 'Save the action items' })],
      product: [chat('s-product', 'Muzhi', { busy: true, currentTask: 'Write the weekly summary' })],
      idle: [chat('s-idle', 'Zhiwei')],
    }));
    render(<RosterPage onNewChat={vi.fn()} />);
    for (const id of ['notes', 'product', 'idle']) fireEvent.click(await screen.findByTestId(`roster-expand-${id}`));

    expect(screen.getByTestId('roster-chat-s-notes').textContent).toBe('JiyanAlphaSave the action itemsWaiting for you');
    expect(screen.getByTestId('roster-chat-s-product').textContent).toBe('MuzhiAlphaWrite the weekly summaryWorking');
    expect(screen.getByTestId('roster-chat-s-idle').textContent).toBe('ZhiweiAlpha');
  });

  it('does not repeat a title that already is the task, and keeps task text out of the search', async () => {
    setup(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => role(id, `Expert ${id}`)), () => ({
      a: [chat('s-a', 'Plan the offsite', { kind: 'side', busy: true, currentTask: 'Plan the offsite' })],
      b: [chat('s-b', 'Expert b', { busy: true, currentTask: 'UNIQUE_TASK_WORDS' })],
    }));
    render(<RosterPage onNewChat={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('roster-expand-a'));
    expect(screen.getByTestId('roster-chat-s-a').textContent).toBe('Plan the offsiteWorking');

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'UNIQUE_TASK_WORDS' } });
    expect(screen.queryByTestId('roster-page-b')).toBeNull();
  });

  it('stops showing Working when only the background task ledger reports the end', async () => {
    let busy = true;
    setup([role('product', 'Muzhi')], () => ({ product: [chat('s-product', 'Muzhi', { busy })] }));
    const task = { id: 't-1', sessionId: 's-product', status: 'running' } as unknown as Task;
    useBackgroundTaskStore.setState({ tasks: [task] });
    render(<RosterPage onNewChat={vi.fn()} />);
    expect(await screen.findByRole('img', { name: 'Working' })).toBeTruthy();

    busy = false;
    await act(async () => { useBackgroundTaskStore.setState({ tasks: [{ ...task, status: 'completed' } as Task] }); });
    await waitFor(() => expect(screen.queryByRole('img', { name: 'Working' })).toBeNull());
  });

  it('shows Working for a queued or running chat, and not after the user stopped or paused it', async () => {
    setup([role('product', 'Muzhi')], () => ({ product: [chat('s-product', 'Muzhi')] }));
    render(<RosterPage onNewChat={vi.fn()} />);
    await screen.findByTestId('roster-expand-product');
    const dotAfter = async (status: SessionStatus) => {
      await act(async () => { useTaskStore.getState().updateSessionState('s-product', { status }); });
      return screen.queryByRole('img', { name: 'Working' }) !== null;
    };
    const seen: Record<string, boolean> = {};
    for (const status of ['queued', 'running', 'cancelling', 'cancelled', 'paused', 'idle', 'error'] as const) {
      seen[status] = await dotAfter(status);
    }
    expect(seen).toEqual({
      queued: true, running: true, cancelling: true, cancelled: false, paused: false, idle: false, error: false,
    });
  });

  it('asks the host for chats that hold an unsent draft even when they are not loaded', async () => {
    writeComposerDraft(composerDraftStorageKey('old-draft', false), 'Unsent note');
    writeComposerDraft(composerDraftStorageKey(null, false), 'Home box note');
    setup([role('product', 'Muzhi')], (payload) => ({
      product: [
        chat('s-product', 'Muzhi'),
        ...(payload?.draftSessionIds ?? []).map((id) => chat(id, 'Older chat', { kind: 'other' })),
      ],
    }));
    render(<RosterPage onNewChat={vi.fn()} />);
    fireEvent.click(await screen.findByTestId('roster-expand-product'));
    expect((await screen.findByTestId('roster-chat-old-draft')).textContent).toBe('Older chatDraft');
    expect(invoke).toHaveBeenCalledWith(IPC_DOMAINS.SESSION, 'expertRosterActivity', { draftSessionIds: ['old-draft'] });
  });

  it('starts folded for an expert whose id is also a built-in object property', async () => {
    setup([role('constructor', 'Casey')], () => ({ constructor: [chat('s-c', 'Casey')] }) as unknown as ExpertRosterActivity);
    render(<RosterPage onNewChat={vi.fn()} />);
    const arrow = await screen.findByTestId('roster-expand-constructor');
    expect(arrow.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(arrow);
    expect(screen.getByTestId('roster-chat-s-c')).toBeTruthy();
  });
});
