// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatInput } from '../../../src/renderer/components/features/chat/ChatInput';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { zh } from '../../../src/renderer/i18n/zh';
import ipcService, { DomainInvokeError } from '../../../src/renderer/services/ipcService';
import { notifyViewEnqueue } from '../../../src/renderer/services/queuedInputClient';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import type { QueuedInput } from '../../../src/shared/contract/queuedInput';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const copy = zh.waitingInputTray;
const water = 'Remind me to bring water';
const editor = () => screen.getByTestId('chat-composer-textarea');
const enter = () => fireEvent.keyDown(editor(), { key: 'Enter', code: 'Enter' });
const row = (id: string) => within(screen.getByTestId('queued-input-row-' + id));
const toasts = () => useToastStore.getState().toasts;
let items: QueuedInput[];
let update: () => Promise<{ updated: boolean }>;
const mutations: { action: string; payload: Partial<QueuedInput> }[] = [];

async function editA() {
  render(<ChatInput isProcessing onSend={async () => false} />);
  await screen.findByTestId('queued-input-row-a');
  fireEvent.click(row('a').getByText(copy.edit));
  expect(screen.getByText(copy.editing)).toBeTruthy();
  expect(editor().textContent).toBe(water);
}

function replaceDraft(text: string) {
  editor().textContent = text;
  fireEvent.input(editor());
}

async function expectNewMessage(expected = water) {
  await waitFor(() => expect(mutations.at(-1)?.action).toBe('enqueue'));
  expect(mutations.filter(call => call.action === 'enqueue')).toHaveLength(1);
  const payload = mutations.at(-1)!.payload;
  expect(payload.id).toBeTruthy();
  expect(payload.id).not.toBe('a');
  expect(payload.envelope?.content).toBe(expected);
  expect(payload.envelope?.clientMessageId).toBe(payload.id);
}

describe('ChatInput queued edits', () => {
  beforeEach(() => {
    localStorage.clear();
    useToastStore.setState({ toasts: [] });
    useAppStore.setState({ language: 'zh' });
    useSessionStore.setState({
      sessions: ['first', 'second'].map(id => ({
        id, title: id, projectId: 'trip', messageCount: 1, turnCount: 1, createdAt: 1, updatedAt: 1,
      } as SessionWithMeta)),
      currentSessionId: 'first', messages: [],
    });
    items = [{
      id: 'a', sessionId: 'first', envelope: { content: water }, status: 'queued',
      retryCount: 0, position: 0, pausedReason: null, createdAt: 1, updatedAt: 1,
    }];
    mutations.length = 0;
    update = async () => ({ updated: true });
    vi.spyOn(ipcService, 'invokeDomain').mockImplementation(async (domain, action, data) => {
      if (domain !== IPC_DOMAINS.QUEUED_INPUT) throw new Error('no bridge');
      const payload = data as QueuedInput;
      if (action === 'list') return items.filter(item => item.sessionId === payload.sessionId);
      mutations.push({ action, payload });
      if (action === 'update') return update();
      if (action === 'retract') {
        items = items.filter(item => item.id !== payload.id);
        return { retracted: true };
      }
      if (action === 'enqueue') {
        const next = { ...payload, status: 'queued' as const, pausedReason: null };
        items.push(next);
        return next;
      }
      throw new Error(action);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.clear();
    useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [] });
    useToastStore.setState({ toasts: [] });
  });

  it.each(['Enter', 'send button'])('withdraw then %s queues exactly once', async trigger => {
    await editA();
    await act(async () => { fireEvent.click(row('a').getByText(copy.retract)); });
    expect(screen.queryByTestId('queued-input-tray')).toBeNull();
    expect(editor().textContent).toBe(water);
    if (trigger === 'Enter') enter();
    else fireEvent.click(screen.getByRole('button', { name: /排队|发送/ }));
    await expectNewMessage();
    expect(mutations.map(call => call.action)).toEqual(['retract', 'enqueue']);
    expect(toasts()).toHaveLength(0);
  });

  describe.each(['Enter', 'send button'])('fresh submission via %s', trigger => {
    async function withdrawAndSubmit() {
      await act(async () => { fireEvent.click(row('a').getByText(copy.retract)); });
      expect(screen.queryByTestId('queued-input-row-a')).toBeNull();
      expect(mutations).toMatchObject([{ action: 'retract', payload: { id: 'a' } }]);

      const fresh = 'Suggest a five-word title for the book-club checklist.';
      replaceDraft(fresh);
      if (trigger === 'Enter') enter();
      else fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));

      await expectNewMessage(fresh);
      await waitFor(() => expect(editor().textContent).toBe(''));
      expect(editor().getAttribute('contenteditable')).toBe('true');
      expect(mutations.map(call => call.action)).toEqual(['retract', 'enqueue']);
      expect(mutations[1].payload.sessionId).toBe('first');
      expect(toasts()).toHaveLength(0);
    }

    it('queues a fresh message after changing the draft and withdrawing', async () => {
      await editA();
      replaceDraft('Add a short reminder to bring water bottles.');
      expect(row('a').getByText(copy.editing)).toBeTruthy();
      await withdrawAndSubmit();
    });

    it('queues a fresh message after Escape and withdrawal', async () => {
      await editA();
      editor().focus();
      expect(document.activeElement).toBe(editor());
      fireEvent.keyDown(editor(), { key: 'Escape', code: 'Escape' });
      expect(row('a').getByText(copy.editing)).toBeTruthy();
      expect(editor().textContent).toBe(water);
      await withdrawAndSubmit();
    });
  });

  it('shows the gone notice if the host wins the withdrawal race', async () => {
    await editA();
    items[0].status = 'consumed';
    vi.mocked(ipcService.invokeDomain).mockResolvedValueOnce({ retracted: false });
    fireEvent.click(row('a').getByText(copy.retract));
    await waitFor(() => expect(toasts()).toMatchObject([{ type: 'info', message: copy.editGone }]));
    expect(editor().textContent).toBe(water);
    expect(screen.queryByText(copy.editing)).toBeNull();
    expect(mutations).toHaveLength(0);
  });

  it('keeps the original edit on withdrawal transport failure', async () => {
    await editA();
    vi.mocked(ipcService.invokeDomain).mockRejectedValueOnce(new Error('offline'));
    fireEvent.click(row('a').getByText(copy.retract));
    await waitFor(() => expect(toasts()).toMatchObject([{ type: 'error', message: copy.editFailed }]));
    expect(row('a').getByText(copy.editing)).toBeTruthy();
    expect(editor().textContent).toBe(water);
    enter();
    await waitFor(() => expect(mutations.at(-1)).toMatchObject({ action: 'update', payload: { id: 'a' } }));
  });

  it('withdrawing B preserves the edit of A', async () => {
    items.push({ ...items[0], id: 'b' });
    await editA();
    fireEvent.click(row('b').getByText(copy.retract));
    expect(row('a').getByText(copy.editing)).toBeTruthy();
    enter();
    await waitFor(() => expect(editor().textContent).toBe(''));
    expect(mutations.at(-1)).toMatchObject({ action: 'update', payload: { id: 'a', content: water } });
  });

  it.each(['refresh', 'updated:false', 'INVALID_STATE'])('%s keeps text and waits for the next Enter', async outcome => {
    await editA();
    if (outcome === 'refresh') {
      items[0].status = 'consumed';
      await act(async () => notifyViewEnqueue('first'));
    } else {
      update = async () => {
        if (outcome === 'INVALID_STATE') throw new DomainInvokeError(outcome, 'Queued input is not editable');
        return { updated: false };
      };
      enter();
    }
    await waitFor(() => expect(toasts()).toMatchObject([{ type: 'info', message: copy.editGone }]));
    expect(screen.queryByText(copy.editing)).toBeNull();
    expect(editor().textContent).toBe(water);
    expect(mutations.map(call => call.action)).toEqual(outcome === 'refresh' ? [] : ['update']);
    enter();
    await expectNewMessage();
  });

  it('keeps editing and lets the user retry a transient failure', async () => {
    await editA();
    update = async () => { throw new DomainInvokeError('INTERNAL_ERROR', 'private detail'); };
    enter();
    await waitFor(() => expect(toasts()).toMatchObject([{ type: 'error', message: copy.editFailed }]));
    expect(row('a').getByText(copy.editing)).toBeTruthy();
    expect(editor().textContent).toBe(water);
    update = async () => ({ updated: true });
    enter();
    await waitFor(() => expect(editor().textContent).toBe(''));
    expect(mutations.map(call => call.action)).toEqual(['update', 'update']);
  });

  it('shows the withdrawn draft after switching sessions in the same project', async () => {
    await editA();
    await act(async () => { fireEvent.click(row('a').getByText(copy.retract)); });
    await act(async () => useSessionStore.setState({ currentSessionId: 'second' }));
    expect(editor().textContent).toBe('');
    await act(async () => useSessionStore.setState({ currentSessionId: 'first' }));
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(water);
    expect(screen.queryByText(copy.editing)).toBeNull();
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect(editor().textContent).toBe(water);
    enter();
    await expectNewMessage();
  });
});
