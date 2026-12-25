// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastContainer } from '../../../src/renderer/components/Toast';
import { ChatInput } from '../../../src/renderer/components/features/chat/ChatInput';
import {
  COMPOSER_DRAFT_DEBOUNCE_MS,
  COMPOSER_DRAFT_SEND_TIMEOUT_MS,
  composerDraftStorageKey,
  readComposerDraftEntries,
} from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { zh } from '../../../src/renderer/i18n/zh';
import ipcService, { DomainInvokeError } from '../../../src/renderer/services/ipcService';
import { notifyViewEnqueue } from '../../../src/renderer/services/queuedInputClient';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import type { QueuedInput, QueuedInputSettledEvent } from '../../../src/shared/contract/queuedInput';
import { IPC_CHANNELS, IPC_DOMAINS } from '../../../src/shared/ipc';

const copy = zh.waitingInputTray;
const water = 'Remind me to bring water';
const editor = () => screen.getByTestId('chat-composer-textarea');
const enter = () => fireEvent.keyDown(editor(), { key: 'Enter', code: 'Enter' });
const row = (id: string) => within(screen.getByTestId('queued-input-row-' + id));
const toasts = () => useToastStore.getState().toasts;
let items: QueuedInput[];
let update: () => Promise<{ updated: boolean }>;
const mutations: { action: string; payload: Partial<QueuedInput> }[] = [];

const onSend = vi.fn(async () => false);
let settled: (event: QueuedInputSettledEvent) => void;
async function transition(status: QueuedInputSettledEvent['status']) {
  items[0].status = status;
  await act(async () => settled({ sessionId: 'first', id: 'a', status }));
}

const sending = {
  en: 'The original message is being sent. Your edit stays here. If sending fails, it returns to the queue and your edit applies to it.',
  zh: '原消息正在发出，你的修改先留在这里。没发出去的话它会回到队列，修改会改到原消息上。',
};

const gone = {
  en: 'The original message is no longer in the queue. Your edit is still here. Send it to create a new message.',
  zh: '原消息已不在队列中。你的修改还在输入框里，发送后会成为一条新消息。',
};

async function editA(language: 'en' | 'zh' = 'zh') {
  useAppStore.setState({ language });
  render(<ToastContainer />);
  render(<ChatInput isProcessing onSend={onSend} />);
  await screen.findByTestId('queued-input-row-a');
  fireEvent.click(row('a').getByText(language === 'zh' ? copy.edit : 'Edit'));
  expect(screen.getByText(language === 'zh' ? copy.editing : 'Editing')).toBeTruthy();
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
    onSend.mockClear();
    vi.spyOn(ipcService, 'on').mockImplementation((channel, listener) => {
      if (channel === IPC_CHANNELS.QUEUED_INPUT_SETTLED) settled = listener as typeof settled;
      return () => {};
    });
    update = async () => ({ updated: true });
    vi.spyOn(ipcService, 'invokeDomain').mockImplementation(async (domain, action, data) => {
      if (domain !== IPC_DOMAINS.QUEUED_INPUT) throw new Error('no bridge');
      const payload = data as QueuedInput;
      if (action === 'list') return items.filter(item => item.sessionId === payload.sessionId);
      mutations.push({ action, payload });
      if (action === 'update') {
        const result = await update();
        const target = items.find(item => item.id === payload.id);
        if (result.updated && target) target.envelope.content = (data as { content: string }).content;
        return result;
      }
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

  it.each(['success', 'failure', 'timeout'] as const)(
    'G1: %s of an earlier send does not persist a queued edit or erase any unhandled draft',
    async (outcome) => {
      vi.useFakeTimers();
      try {
        const key = composerDraftStorageKey('first', false)!;
        const older = 'Earlier draft';
        const sent = 'Message being sent';
        const followUp = 'Follow-up message';
        localStorage.setItem(key, JSON.stringify({ v: 2, text: older }));
        const pending = Promise.withResolvers<boolean>();
        const deferredSend = vi.fn(() => pending.promise);
        const first = render(<ChatInput onSend={deferredSend} />);
        await act(async () => {});
        replaceDraft(sent);
        fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
        expect(deferredSend).toHaveBeenCalledOnce();
        replaceDraft(followUp);
        await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
        expect(readComposerDraftEntries(key).map(({ text }) => text)).toEqual([followUp, sent, older]);

        fireEvent.click(row('a').getByText(copy.edit));
        expect(editor().textContent).toBe(water);
        expect(readComposerDraftEntries(key).map(({ text }) => text)).toEqual([followUp, sent, older]);
        await act(async () => {
          if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SEND_TIMEOUT_MS);
          else pending.resolve(outcome === 'success');
        });
        expect(readComposerDraftEntries(key).map(({ text }) => text)).toEqual(
          outcome === 'success' ? [followUp, older] : [followUp, sent, older],
        );

        if (outcome === 'success') {
          await act(async () => { enter(); });
          expect(mutations.at(-1)).toMatchObject({ action: 'update' });
          first.unmount();
          render(<ChatInput onSend={onSend} />);
          await act(async () => {});
          const notices = screen.getAllByTestId('unsent-draft-notice');
          expect(notices).toHaveLength(2);
          expect(notices[0].textContent).toContain(followUp);
          expect(notices[1].textContent).toContain(older);
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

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

  it('preserves the existing rejected edit exit after retries are exhausted', async () => {
    await editA();
    replaceDraft('Keep after failure');
    await transition('sending');
    await transition('failed');
    expect(row('a').getByText(copy.editing)).toBeTruthy();
    expect(toasts()).toHaveLength(0);
    update = async () => { throw new DomainInvokeError('INVALID_STATE', 'not editable'); };
    enter();
    await waitFor(() => expect(toasts()).toMatchObject([{ type: 'info', message: copy.editGone }]));
    expect(editor().textContent).toBe('Keep after failure');
    expect(row('a').queryByText(copy.editing)).toBeNull();
    expect(mutations.map(call => call.action)).toEqual(['update']);
    expect(onSend).not.toHaveBeenCalled();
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
      items = [];
      update = async () => {
        if (outcome === 'INVALID_STATE') throw new DomainInvokeError(outcome, 'Queued input is not editable');
        return { updated: false };
      };
      enter();
    }
    await waitFor(() => expect(toasts()).toMatchObject([{ type: 'info', message: copy.editGone }]));
    expect(screen.queryByText(copy.editing)).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('queued-input-row-a')).toBeNull());
    expect(document.activeElement).toBe(editor());
    expect(editor().textContent).toBe(water);
    expect(mutations.map(call => call.action)).toEqual(outcome === 'refresh' ? [] : ['update']);
    enter();
    await expectNewMessage();
  });

  describe.each(['en', 'zh'] as const)('%s queued edit notices', language => {
    it('blocks Enter and Send before the sending list resolves and updates only the requeued original', async () => {
      await editA(language);
      replaceDraft('Edited once');
      const pending = Promise.withResolvers<QueuedInput[]>();
      vi.mocked(ipcService.invokeDomain).mockImplementationOnce(() => pending.promise);
      await transition('sending');
      expect(screen.getByText(sending[language])).toBeTruthy();
      const calls = vi.mocked(ipcService.invokeDomain).mock.calls.length;
      await act(async () => {
        enter();
        fireEvent.click(screen.getByRole('button', { name: language === 'zh' ? zh.chatInput.sendAria : 'Send message' }));
      });
      expect(ipcService.invokeDomain).toHaveBeenCalledTimes(calls);
      expect(mutations).toHaveLength(0);
      expect(editor().textContent).toBe('Edited once');
      await transition('queued');
      await act(async () => pending.resolve([{ ...items[0], status: 'sending' }]));
      expect(screen.queryByText(sending[language])).toBeNull();
      expect(row('a').getByText(language === 'zh' ? copy.editing : 'Editing')).toBeTruthy();
      expect(toasts()).toHaveLength(0);
      enter();
      await waitFor(() => expect(editor().textContent).toBe(''));
      expect(mutations).toEqual([{ action: 'update', payload: { id: 'a', content: 'Edited once' } }]);
      expect(items).toMatchObject([{ id: 'a', status: 'queued', envelope: { content: 'Edited once' } }]);
      expect(onSend).not.toHaveBeenCalled();
    });

    it('rechecks INVALID_STATE when a claim beats the event and keeps the edit through requeue', async () => {
      await editA(language);
      items[0].status = 'sending';
      update = async () => { throw new DomainInvokeError('INVALID_STATE', 'not editable'); };
      enter();
      expect(await screen.findByText(sending[language])).toBeTruthy();
      await transition('queued');
      expect(toasts()).toHaveLength(0);
      expect(editor().textContent).toBe(water);
      expect(mutations.map(call => call.action)).toEqual(['update']);
      expect(onSend).not.toHaveBeenCalled();
    });

    it('keeps the edit retryable on an ordinary failure', async () => {
      await editA(language);
      replaceDraft('Still editing');
      update = async () => { throw new Error('offline'); };
      enter();
      const message = language === 'zh' ? '没改成，请再试一次。' : "Couldn't save the edit. Please try again.";
      expect(await screen.findByText(message)).toBeTruthy();
      expect(screen.getByTestId('queued-input-tray').getAttribute('data-editing')).toBe('true');
      expect(editor().textContent).toBe('Still editing');
      expect(document.activeElement).toBe(editor());
      expect(mutations.map(call => call.action)).toEqual(['update']);
    });

    it.each(['INVALID_STATE', 'updated:false', 'sending', 'consumed', 'dispatch wins'])(
      '%s shows a truthful notice once and preserves the other row',
      async outcome => {
        items.push({ ...items[0], id: 'b' });
        await editA(language);
        const draft = 'Bring water bottles';
        replaceDraft(draft);
        if (outcome === 'sending' || outcome === 'consumed') {
          items[0].status = outcome;
          await act(async () => notifyViewEnqueue('first'));
        } else if (outcome === 'dispatch wins') {
          items[0].status = 'sending';
          vi.mocked(ipcService.invokeDomain).mockResolvedValueOnce({ retracted: false });
          fireEvent.click(row('a').getByText(language === 'zh' ? '撤回' : 'Withdraw'));
        } else {
          items.shift();
          update = async () => {
            if (outcome === 'INVALID_STATE') throw new DomainInvokeError(outcome, 'not editable');
            return { updated: false };
          };
          enter();
        }
        if (outcome === 'sending' || outcome === 'dispatch wins') {
          expect(await screen.findByText(sending[language])).toBeTruthy();
          expect(toasts()).toHaveLength(0);
          await transition('consumed');
          expect(screen.queryByText(sending[language])).toBeNull();
        }
        expect(await screen.findByText(gone[language])).toBeTruthy();
        expect(onSend).not.toHaveBeenCalled();
        expect(mutations.filter(call => call.action === 'update')).toHaveLength(
          outcome === 'INVALID_STATE' || outcome === 'updated:false' ? 1 : 0,
        );
        await waitFor(() => expect(screen.queryByTestId('queued-input-row-a')).toBeNull());
        expect(screen.getByTestId('queued-input-row-b')).toBeTruthy();
        expect(toasts()).toHaveLength(1);
        expect(editor().textContent).toBe(draft);
        expect(document.activeElement).toBe(editor());
        expect(mutations.some(call => call.action === 'enqueue')).toBe(false);
        act(() => { useToastStore.getState().addToast('info', 'Unrelated notice'); });
        await act(async () => { enter(); });
        await expectNewMessage(draft);
        expect(screen.queryByText(gone[language])).toBeNull();
        expect(screen.getByText('Unrelated notice')).toBeTruthy();
      },
    );
  });

  it.each(['withdraw', 'refresh'])('ignores a late update after %s wins', async winner => {
    await editA();
    replaceDraft('Keep this draft');
    const pending = Promise.withResolvers<{ updated: boolean }>();
    update = () => pending.promise;
    enter();
    if (winner === 'withdraw') {
      const button = row('a').getByText(copy.retract);
      button.focus();
      await act(async () => { fireEvent.click(button); });
    } else {
      items = [];
      await act(async () => notifyViewEnqueue('first'));
    }
    await act(async () => pending.resolve({ updated: false }));
    expect(toasts()).toHaveLength(winner === 'withdraw' ? 0 : 1);
    expect(screen.queryByTestId('queued-input-row-a')).toBeNull();
    expect(editor().textContent).toBe('Keep this draft');
    expect(document.activeElement).toBe(editor());
  });

  it('keeps editing and lets the user retry a transient failure', async () => {
    await editA();
    update = async () => { throw new DomainInvokeError('INTERNAL_ERROR', 'private detail'); };
    enter();
    await waitFor(() => expect(toasts()).toMatchObject([{ type: 'error', message: copy.editFailed }]));
    expect(row('a').getByText(copy.editing)).toBeTruthy();
    expect(editor().textContent).toBe(water);
    expect(document.activeElement).toBe(editor());
    expect(screen.getByText('没改成，请再试一次。')).toBeTruthy();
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
