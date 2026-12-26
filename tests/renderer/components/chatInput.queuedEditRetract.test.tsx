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
  writeComposerDraft,
} from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { zh } from '../../../src/renderer/i18n/zh';
import ipcService, { DomainInvokeError } from '../../../src/renderer/services/ipcService';
import { notifyViewEnqueue } from '../../../src/renderer/services/queuedInputClient';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import type { MessageAttachment } from '../../../src/shared/contract';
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
        const updatePayload = data as { content: string; attachments?: MessageAttachment[] };
        if (result.updated && target) {
          target.envelope.content = updatePayload.content;
          if (updatePayload.attachments !== undefined) {
            target.envelope.attachments = updatePayload.attachments;
          }
        }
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

  it('keeps the idle draft behind a reference left after a queued save', async () => {
    const key = composerDraftStorageKey('first', false)!;
    const sessions = [{ id: 'second', title: 'Planning chat' }];
    const idle = 'Continue planning';
    writeComposerDraft(key, idle, [], localStorage, [], [], { sessions, artifacts: [] });
    const view = render(<ChatInput isProcessing onSend={onSend} />);
    await screen.findByTestId('queued-input-row-a');
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect(editor().textContent).toContain(idle);
    fireEvent.click(row('a').getByText(copy.edit));
    await act(async () => { enter(); });
    expect(mutations.at(-1)).toMatchObject({ action: 'update' });
    expect(screen.queryByText(copy.editing)).toBeNull();
    await waitFor(() => expect(readComposerDraftEntries(key)[0]?.text).toBe(''));
    expect(readComposerDraftEntries(key).map(entry => entry.text)).toEqual(['', idle]);
    view.unmount();
    render(<ChatInput isProcessing onSend={onSend} />);
    fireEvent.click(screen.getAllByTestId('unsent-draft-put-back')[1]);
    expect(editor().textContent).toContain(idle);
    expect(editor().textContent).toContain('Planning chat');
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
      expect(mutations).toEqual([{ action: 'update', payload: { id: 'a', content: 'Edited once', attachments: [] } }]);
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

  describe('queued edit attachments', () => {
    const weeklyReport: MessageAttachment = {
      id: 'att-weekly',
      type: 'file',
      category: 'text',
      name: '项目周报.md',
      size: 128,
      mimeType: 'text/markdown',
      path: '/workspace/项目周报.md',
      data: '# 项目周报',
    };
    const meetingNotes: MessageAttachment = {
      id: 'att-meeting',
      type: 'file',
      category: 'text',
      name: '会议纪要.md',
      size: 256,
      mimeType: 'text/markdown',
      path: '/workspace/会议纪要.md',
      data: '# 会议纪要',
    };
    const removeButton = (name: string) =>
      screen.getByLabelText(zh.chatInput.attachRemoveAria.replace('{name}', name));

    function setTwoFileItem(content = 'Compare the two attached files') {
      items = [{
        id: 'a',
        sessionId: 'first',
        envelope: { content, attachments: [weeklyReport, meetingNotes] },
        status: 'queued',
        retryCount: 0,
        position: 0,
        pausedReason: null,
        createdAt: 1,
        updatedAt: 1,
      }];
    }

    async function renderAndEditA() {
      const view = render(
        <>
          <ToastContainer />
          <ChatInput isProcessing onSend={onSend} />
        </>,
      );
      await screen.findByTestId('queued-input-row-a');
      fireEvent.click(row('a').getByText(copy.edit));
      expect(screen.getByText(copy.editing)).toBeTruthy();
      return view;
    }

    function pickFile(container: HTMLElement, file: File) {
      const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]');
      if (!fileInput) throw new Error('file input not found');
      Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
      fireEvent.change(fileInput);
    }

    it('restores both files on edit, removes one, saves exact remaining file, and re-opens with one', async () => {
      setTwoFileItem();
      await renderAndEditA();
      expect(removeButton('项目周报.md')).toBeTruthy();
      expect(removeButton('会议纪要.md')).toBeTruthy();

      fireEvent.click(removeButton('会议纪要.md'));
      expect(screen.queryByLabelText(zh.chatInput.attachRemoveAria.replace('{name}', '会议纪要.md'))).toBeNull();
      expect(removeButton('项目周报.md')).toBeTruthy();

      enter();
      await waitFor(() => expect(mutations).toHaveLength(1));
      expect(mutations[0]).toEqual({
        action: 'update',
        payload: {
          id: 'a',
          content: 'Compare the two attached files',
          attachments: [weeklyReport],
        },
      });
      expect((mutations[0].payload as { attachments?: MessageAttachment[] }).attachments?.[0]).toBe(weeklyReport);
      await waitFor(() => expect(editor().getAttribute('data-plain-text')).toBe(''));
      expect(screen.queryByLabelText(zh.chatInput.attachRemoveAria.replace('{name}', '项目周报.md'))).toBeNull();

      // Re-opening shows only the remaining file.
      fireEvent.click(row('a').getByText(copy.edit));
      expect(removeButton('项目周报.md')).toBeTruthy();
      expect(screen.queryByLabelText(zh.chatInput.attachRemoveAria.replace('{name}', '会议纪要.md'))).toBeNull();
    });

    it('removes all files while keeping text and saves an empty attachment list', async () => {
      setTwoFileItem();
      await renderAndEditA();
      fireEvent.click(removeButton('项目周报.md'));
      fireEvent.click(removeButton('会议纪要.md'));

      enter();
      await waitFor(() => expect(mutations).toHaveLength(1));
      expect(mutations[0]).toEqual({
        action: 'update',
        payload: {
          id: 'a',
          content: 'Compare the two attached files',
          attachments: [],
        },
      });
      expect(items[0].envelope.attachments).toEqual([]);
      await waitFor(() => expect(editor().getAttribute('data-plain-text')).toBe(''));
    });

    it('keeps both files once each in original order when editing text only', async () => {
      setTwoFileItem();
      await renderAndEditA();
      replaceDraft('Updated wording only');

      enter();
      await waitFor(() => expect(mutations).toHaveLength(1));
      const sent = mutations[0].payload as { id: string; content: string; attachments: MessageAttachment[] };
      expect(sent.id).toBe('a');
      expect(sent.content).toBe('Updated wording only');
      expect(sent.attachments).toEqual([weeklyReport, meetingNotes]);
      expect(sent.attachments[0]).toBe(weeklyReport);
      expect(sent.attachments[1]).toBe(meetingNotes);
    });

    it('shows files-only row, opens edit with file visible, adds another file and saves, and ignores empty save', async () => {
      items = [{
        id: 'a',
        sessionId: 'first',
        envelope: { content: '', attachments: [meetingNotes] },
        status: 'queued',
        retryCount: 0,
        position: 0,
        pausedReason: null,
        createdAt: 1,
        updatedAt: 1,
      }];
      vi.spyOn(ipcService, 'getPathForFile').mockResolvedValue('/workspace/项目周报.md');

      const { container } = await renderAndEditA();
      expect(row('a').getByText('会议纪要.md')).toBeTruthy();
      expect(removeButton('会议纪要.md')).toBeTruthy();

      // Removing the only file leaves neither text nor files: Enter does nothing.
      fireEvent.click(removeButton('会议纪要.md'));
      enter();
      await act(async () => { await Promise.resolve(); });
      expect(mutations).toHaveLength(0);
      expect(row('a').getByText(copy.editing)).toBeTruthy();

      // Re-open original item, add 项目周报.md, and save both with empty text.
      fireEvent.click(row('a').getByText(copy.edit));
      expect(removeButton('会议纪要.md')).toBeTruthy();
      pickFile(container, new File(['# 项目周报'], '项目周报.md', { type: 'text/markdown' }));
      await waitFor(() => expect(removeButton('项目周报.md')).toBeTruthy());

      enter();
      await waitFor(() => expect(mutations).toHaveLength(1));
      const saved = mutations[0].payload as { id: string; content: string; attachments: MessageAttachment[] };
      expect(saved.id).toBe('a');
      expect(saved.content).toBe('');
      expect(saved.attachments.map(a => a.name)).toEqual(['会议纪要.md', '项目周报.md']);
      expect(saved.attachments[0]).toBe(meetingNotes);
      await waitFor(() => expect(screen.queryByLabelText(zh.chatInput.attachRemoveAria.replace('{name}', '会议纪要.md'))).toBeNull());
    });

    it('clears text and files after save so neither leaks into the next message or saved draft', async () => {
      setTwoFileItem();
      await renderAndEditA();
      enter();
      await waitFor(() => expect(mutations).toHaveLength(1));
      await waitFor(() => expect(editor().getAttribute('data-plain-text')).toBe(''));
      expect(screen.queryByLabelText(zh.chatInput.attachRemoveAria.replace('{name}', '项目周报.md'))).toBeNull();
      expect(screen.queryByLabelText(zh.chatInput.attachRemoveAria.replace('{name}', '会议纪要.md'))).toBeNull();
      expect(localStorage.length).toBe(0);

      replaceDraft('Brand new follow-up');
      enter();
      await expectNewMessage('Brand new follow-up');
      const enqueued = mutations.at(-1)!.payload.envelope;
      expect(enqueued?.attachments ?? []).toEqual([]);
    });

    it.each(['withdrawn', 'consumed'] as const)(
      'keeps text and files when item is %s during edit and sends one new message carrying both',
      async outcome => {
        setTwoFileItem();
        await renderAndEditA();
        fireEvent.click(removeButton('会议纪要.md'));

        if (outcome === 'withdrawn') {
          await act(async () => { fireEvent.click(row('a').getByText(copy.retract)); });
        } else {
          items[0].status = 'consumed';
          await act(async () => notifyViewEnqueue('first'));
        }
        await waitFor(() => expect(screen.queryByText(copy.editing)).toBeNull());
        expect(editor().getAttribute('data-plain-text')).toBe('Compare the two attached files');
        expect(removeButton('项目周报.md')).toBeTruthy();

        enter();
        await expectNewMessage('Compare the two attached files');
        const enqueued = mutations.filter(call => call.action === 'enqueue');
        expect(enqueued).toHaveLength(1);
        expect(enqueued[0].payload.envelope?.attachments).toEqual([weeklyReport]);
      },
    );

    it('waits for an in-flight upload on save and includes the uploaded file', async () => {
      items = [{
        id: 'a',
        sessionId: 'first',
        envelope: { content: 'Check reports', attachments: [meetingNotes] },
        status: 'queued',
        retryCount: 0,
        position: 0,
        pausedReason: null,
        createdAt: 1,
        updatedAt: 1,
      }];
      let resolvePath: ((path: string) => void) | null = null;
      vi.spyOn(ipcService, 'getPathForFile').mockImplementation(() => new Promise<string>((resolve) => {
        resolvePath = resolve;
      }));

      const { container } = await renderAndEditA();
      pickFile(container, new File(['# 项目周报'], '项目周报.md', { type: 'text/markdown' }));
      await waitFor(() => expect(screen.getByTestId('composer-upload-status')).toBeTruthy());

      enter();
      expect(mutations).toHaveLength(0);
      expect(screen.getByTestId('composer-upload-status').getAttribute('data-pending-send')).toBe('true');

      await act(async () => { resolvePath!('/workspace/项目周报.md'); });
      await waitFor(() => expect(mutations).toHaveLength(1));
      const saved = mutations[0].payload as { id: string; content: string; attachments: MessageAttachment[] };
      expect(saved.id).toBe('a');
      expect(saved.content).toBe('Check reports');
      expect(saved.attachments.map(a => a.name)).toEqual(['会议纪要.md', '项目周报.md']);
    });

    it('saves both overlapping upload batches after one Enter in a queued edit', async () => {
      setTwoFileItem('Check reports');
      const first = Promise.withResolvers<string>();
      const second = Promise.withResolvers<string>();
      vi.spyOn(ipcService, 'getPathForFile').mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
      const { container } = await renderAndEditA();
      pickFile(container, new File(['first'], 'first.txt', { type: 'text/plain' }));
      pickFile(container, new File(['second'], 'second.txt', { type: 'text/plain' }));
      enter();

      await act(async () => first.resolve('/workspace/first.txt'));
      expect(mutations).toHaveLength(0);
      await act(async () => second.resolve('/workspace/second.txt'));
      await waitFor(() => expect(mutations).toHaveLength(1));
      const saved = mutations[0].payload as { id: string; content: string; attachments: MessageAttachment[] };
      expect(saved.id).toBe('a');
      expect(saved.content).toBe('Check reports');
      expect(saved.attachments.map(({ name }) => name)).toEqual(['项目周报.md', '会议纪要.md', 'first.txt', 'second.txt']);
      expect(items[0].envelope.attachments).toEqual(saved.attachments);
    });

    it('does not move the in-flight file to a different queued edit', async () => {
      setTwoFileItem();
      items.push({ ...items[0], id: 'b', envelope: { content: 'Second edit' }, position: 1 });
      const pending = Promise.withResolvers<string>();
      vi.spyOn(ipcService, 'getPathForFile').mockReturnValue(pending.promise);
      const { container } = await renderAndEditA();
      pickFile(container, new File(['late'], 'late.txt', { type: 'text/plain' }));
      fireEvent.click(row('b').getByText(copy.edit));
      expect(editor().getAttribute('data-plain-text')).toBe('Second edit');
      await act(async () => pending.resolve('/workspace/late.txt'));
      await waitFor(() => expect(toasts()).toContainEqual(expect.objectContaining({
        type: 'warning', message: zh.chatInput.uploadEditLeft,
      })));
      expect(screen.queryByLabelText(zh.chatInput.attachRemoveAria.replace('{name}', 'late.txt'))).toBeNull();
      expect(mutations).toHaveLength(0);
    });

    it('keeps a file added while saving a queued edit', async () => {
      setTwoFileItem();
      const key = composerDraftStorageKey('first', false)!;
      writeComposerDraft(key, 'Idle message');
      const pending = Promise.withResolvers<{ updated: boolean }>();
      update = () => pending.promise;
      vi.spyOn(ipcService, 'getPathForFile').mockResolvedValue('/workspace/late.txt');
      const { container } = await renderAndEditA();
      enter();
      await waitFor(() => expect(mutations).toHaveLength(1));
      pickFile(container, new File(['late'], 'late.txt', { type: 'text/plain' }));
      await waitFor(() => expect(removeButton('late.txt')).toBeTruthy());
      await act(async () => pending.resolve({ updated: true }));
      expect(removeButton('late.txt')).toBeTruthy();
      expect(items[0].envelope.attachments).toEqual([weeklyReport, meetingNotes]);
      expect(screen.queryByText(copy.editing)).toBeNull();
      await waitFor(() => expect(readComposerDraftEntries(key)).toMatchObject([
        { text: '', attachments: [{ name: 'late.txt' }] },
        { text: 'Idle message' },
      ]));
    });

    it('keeps the edit open and shows the existing warning notice if an in-flight upload fails', async () => {
      setTwoFileItem('Check reports');
      let resolvePath: ((path: string) => void) | null = null;
      vi.spyOn(ipcService, 'getPathForFile').mockImplementation(() => new Promise<string>((resolve) => {
        resolvePath = resolve;
      }));
      vi.spyOn(ipcService, 'extractDocxHtml').mockResolvedValue(null);

      const { container } = await renderAndEditA();
      pickFile(container, new File(['broken'], 'broken.docx'));
      await waitFor(() => expect(screen.getByTestId('composer-upload-status')).toBeTruthy());

      enter();
      expect(mutations).toHaveLength(0);

      await act(async () => { resolvePath!('/workspace/broken.docx'); });
      await waitFor(() => expect(toasts()).toContainEqual(expect.objectContaining({
        type: 'warning',
        message: zh.chatInput.pendingSendUploadFailed,
      })));
      expect(mutations).toHaveLength(0);
      expect(row('a').getByText(copy.editing)).toBeTruthy();
      expect(editor().getAttribute('data-plain-text')).toBe('Check reports');
      expect(removeButton('项目周报.md')).toBeTruthy();
      expect(removeButton('会议纪要.md')).toBeTruthy();
    });

    it('keeps text and files on a failed save and lets the user retry', async () => {
      setTwoFileItem();
      await renderAndEditA();
      fireEvent.click(removeButton('会议纪要.md'));
      update = async () => { throw new Error('network'); };

      enter();
      await waitFor(() => expect(toasts()).toMatchObject([{ type: 'error', message: copy.editFailed }]));
      expect(row('a').getByText(copy.editing)).toBeTruthy();
      expect(editor().getAttribute('data-plain-text')).toBe('Compare the two attached files');
      expect(removeButton('项目周报.md')).toBeTruthy();

      update = async () => ({ updated: true });
      enter();
      await waitFor(() => expect(mutations).toHaveLength(2));
      expect(mutations[1]).toEqual({
        action: 'update',
        payload: { id: 'a', content: 'Compare the two attached files', attachments: [weeklyReport] },
      });
    });

    it('abandoning the edit by switching chats leaves the queued record unchanged', async () => {
      setTwoFileItem();
      await renderAndEditA();
      fireEvent.click(removeButton('会议纪要.md'));
      replaceDraft('Temporary edit');

      await act(async () => useSessionStore.setState({ currentSessionId: 'second' }));
      expect(mutations).toHaveLength(0);
      expect(items[0].envelope).toEqual({
        content: 'Compare the two attached files',
        attachments: [weeklyReport, meetingNotes],
      });

      await act(async () => useSessionStore.setState({ currentSessionId: 'first' }));
      await screen.findByTestId('queued-input-row-a');
      expect(screen.queryByText(copy.editing)).toBeNull();
      fireEvent.click(row('a').getByText(copy.edit));
      expect(removeButton('项目周报.md')).toBeTruthy();
      expect(removeButton('会议纪要.md')).toBeTruthy();
    });
  });
});
