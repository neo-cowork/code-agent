// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STARTUP_TIMEOUTS } from '../../../src/shared/constants';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useMessageActionStore, type SendContext } from '../../../src/renderer/stores/messageActionStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { claimSendInflight, type ChatSendDelivery } from '../../../src/renderer/utils/chatSendState';
import { useWorkbenchFocusStore } from '../../../src/renderer/stores/workbenchFocusStore';

const actions = () => useMessageActionStore.getState();
const element = (line: number, text: string) => ({
  file: '/demo/src/Hero.tsx', relativeFile: 'src/Hero.tsx', line, column: 7, tag: 'button', text,
  rect: { x: 0, y: 0, width: 90, height: 32 },
});
const sent = (line: number, text: string) => ({
  location: { file: '/demo/src/Hero.tsx', line, column: 7 }, tag: 'button', text, rect: { x: 0, y: 0, width: 90, height: 32 },
});
let tabId = '';
const choose = (value: ReturnType<typeof element> | null) => useAppStore.getState().setSelectedElement(tabId, value);
const draft = () => actions().previewFeedback[tabId];
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  useAppStore.setState({ previewTabs: [], activePreviewTabId: null, workbenchTabs: [], workbenchCollapsed: false, workbenchCollapsedByUser: false });
  useAppStore.getState().openLivePreview('http://localhost:5173', 'dev-1');
  tabId = useAppStore.getState().activePreviewTabId!;
  useSessionStore.setState({ currentSessionId: 'session-a' });
  useWorkbenchFocusStore.setState({ workbenchFocused: false });
  useMessageActionStore.setState({ _send: null, _getMessages: null, _restoreComposer: null, previewFeedback: {}, undeliveredSelections: {} });
  useToastStore.setState({ toasts: [] });
  choose(element(42, 'Book'));
  actions().setPreviewFeedbackText(tabId, '  make it blue ');
});
afterEach(() => vi.useRealTimers());

describe('sendPrompt without a chat to send through', () => {
  it('leaves focus mode, waits for the chat, then sends once', async () => {
    useWorkbenchFocusStore.setState({ workbenchFocused: true });
    const send = vi.fn(async () => ({ outcome: 'sent' as const }));
    const result = actions().sendPrompt('hello');
    expect(useWorkbenchFocusStore.getState().workbenchFocused).toBe(false);
    expect(useAppStore.getState().workbenchCollapsed).toBe(false);
    actions().register(send, () => []);
    await expect(result).resolves.toEqual({ outcome: 'sent' });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('closes a workbench that covers the chat without recording it as the user\'s choice', async () => {
    const result = actions().sendPrompt('hello');
    expect(useAppStore.getState().workbenchCollapsed).toBe(true);
    expect(useAppStore.getState().workbenchCollapsedByUser).toBe(false);
    actions().register(() => {}, () => []);
    await expect(result).resolves.toEqual({ outcome: 'sent' });
  });

  it.each([true, false])('reports failure and restores the layout when the chat never comes (focus mode: %s)', async (focused) => {
    vi.useFakeTimers();
    useWorkbenchFocusStore.setState({ workbenchFocused: focused });
    const result = actions().submitPreviewFeedback(tabId);
    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUTS.RENDERER_WINDOW_READY);
    await result;
    expect(useWorkbenchFocusStore.getState().workbenchFocused).toBe(focused);
    expect(useAppStore.getState().workbenchCollapsed).toBe(false);
    expect(draft()).toMatchObject({ text: '  make it blue ', sending: false });
    expect(useToastStore.getState().toasts).toHaveLength(1);
  });

  it('does not claim success when the chat leaves again before the send', async () => {
    const send = vi.fn();
    const result = actions().sendPrompt('hello');
    actions().register(send, () => []);
    actions().unregister();
    await expect(result).resolves.toEqual({ outcome: 'failed' });
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing into another session opened while waiting', async () => {
    const send = vi.fn();
    const result = actions().sendPrompt('hello');
    useSessionStore.setState({ currentSessionId: 'session-b' });
    actions().register(send, () => []);
    await expect(result).resolves.toEqual({ outcome: 'failed' });
    expect(send).not.toHaveBeenCalled();
  });

  it('leaves the workbench alone while a full page covers both', async () => {
    vi.useFakeTimers();
    useAppStore.setState({ showLibraryPanel: true });
    const result = actions().sendPrompt('hello');
    expect(useAppStore.getState().workbenchCollapsed).toBe(false);
    await vi.advanceTimersByTimeAsync(STARTUP_TIMEOUTS.RENDERER_WINDOW_READY);
    await expect(result).resolves.toEqual({ outcome: 'failed' });
    useAppStore.setState({ showLibraryPanel: false });
  });
});

describe('Live Preview feedback', () => {
  it('sends the trimmed text once with the element selected at that moment', async () => {
    let accept = (_: { outcome: 'sent' }) => {};
    const send = vi.fn(() => new Promise<{ outcome: 'sent' }>((resolve) => { accept = resolve; }));
    actions().register(send, () => []);
    const first = actions().submitPreviewFeedback(tabId);
    choose(element(95, 'Hours'));
    await actions().submitPreviewFeedback(tabId);
    expect(draft()).toMatchObject({ text: '  make it blue ', sending: true });
    accept({ outcome: 'sent' });
    await first;
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith('make it blue', { clientMessageId: expect.any(String), livePreviewSelection: sent(42, 'Book') });
    expect(draft()).toBeUndefined();
  });

  it.each([
    ['a refusal', async () => ({ outcome: 'failed' as const })],
    ['an error', async () => { throw new Error('boom'); }],
  ])('keeps the text and selection after %s and retries as the same message', async (_name, fail) => {
    const send = vi.fn(fail as () => Promise<{ outcome: 'failed' | 'sent' }>);
    actions().register(send, () => []);
    await actions().submitPreviewFeedback(tabId);
    expect(draft()).toMatchObject({ text: '  make it blue ', sending: false });
    expect(useAppStore.getState().previewTabs[0].selectedElement).toEqual(element(42, 'Book'));
    send.mockImplementation(async () => ({ outcome: 'sent' }));
    await actions().submitPreviewFeedback(tabId);
    const ids = send.mock.calls.map((call) => (call as unknown as [string, { clientMessageId: string }])[1].clientMessageId);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    expect(draft()).toBeUndefined();
  });

  it('starts a new message when the retry happens in another session', async () => {
    const send = vi.fn(async (_content: string, _context?: { clientMessageId?: string }) => ({ outcome: 'failed' as const }));
    actions().register(send, () => []);
    await actions().submitPreviewFeedback(tabId);
    useSessionStore.setState({ currentSessionId: 'session-b' });
    await actions().submitPreviewFeedback(tabId);
    expect(send.mock.calls[1][1]?.clientMessageId).not.toBe(send.mock.calls[0][1]?.clientMessageId);
  });

  it.each([
    ['other words', () => actions().setPreviewFeedbackText(tabId, 'make it green'), 'make it green', sent(42, 'Book')],
    ['another element', () => choose(element(95, 'Hours')), 'make it blue', sent(95, 'Hours')],
    ['another item of the same list', () => choose(element(42, 'Cancel')), 'make it blue', sent(42, 'Cancel')],
  ])('sends %s as a new message and leaves the failed one its own element', async (_name, change, content, selection) => {
    const send = vi.fn(async (_content: string, _context?: SendContext): Promise<ChatSendDelivery> => ({ outcome: 'failed' }));
    actions().register(send, () => []);
    await actions().submitPreviewFeedback(tabId);
    const failed = draft().submitted!.clientMessageId;
    change();
    send.mockResolvedValue({ outcome: 'sent' });
    await actions().submitPreviewFeedback(tabId);
    expect(send).toHaveBeenLastCalledWith(content, { clientMessageId: expect.any(String), livePreviewSelection: selection });
    expect(send.mock.calls[1][1]?.clientMessageId).not.toBe(failed);
    expect(draft()).toBeUndefined();
    expect(actions().resolveSendContext(undefined, { clientMessageId: failed })?.livePreviewSelection).toEqual(sent(42, 'Book'));
  });

  it('still counts as the same message when only the spacing or the layout changed', async () => {
    const send = vi.fn(async (_content: string, _context?: SendContext): Promise<ChatSendDelivery> => ({ outcome: 'failed' }));
    actions().register(send, () => []);
    await actions().submitPreviewFeedback(tabId);
    actions().setPreviewFeedbackText(tabId, 'make it blue');
    choose({ ...element(42, 'Book'), rect: { x: 5, y: 9, width: 40, height: 20 } });
    await actions().submitPreviewFeedback(tabId);
    expect(send.mock.calls[1][1]?.clientMessageId).toBe(send.mock.calls[0][1]?.clientMessageId);
  });

  it('does not lose new words to a retry of the failed message that is still on its way', async () => {
    const delivered: string[] = [];
    let accept = () => {};
    let refusing = true;
    actions().register((content, context) => claimSendInflight(context!.clientMessageId!, async () => {
      if (refusing) return { outcome: 'failed' };
      await new Promise<void>((resolve) => { accept = resolve; });
      delivered.push(content);
      return { outcome: 'sent' };
    }), () => []);
    await actions().submitPreviewFeedback(tabId);
    refusing = false;
    const retry = actions().sendPrompt('make it blue', { clientMessageId: draft().submitted?.clientMessageId });
    const acceptRetry = accept;
    actions().setPreviewFeedbackText(tabId, 'make it green');
    const second = actions().submitPreviewFeedback(tabId);
    acceptRetry();
    await retry;
    accept();
    await second;
    expect(delivered).toEqual(['make it blue', 'make it green']);
  });

  it('clears the draft when the same message gets through from the chat instead', async () => {
    actions().register(async () => ({ outcome: 'failed' }), () => []);
    await actions().submitPreviewFeedback(tabId);
    actions().settleSend('someone-else', { outcome: 'sent' });
    expect(draft()).toBeDefined();
    actions().settleSend(draft().submitted!.clientMessageId, { outcome: 'steered' });
    expect(draft()).toBeUndefined();
  });

  it('keeps words typed after the failed attempt when that attempt gets through later', async () => {
    const send = vi.fn(async (_content: string, _context?: { clientMessageId?: string }) => ({ outcome: 'failed' as const }));
    actions().register(send, () => []);
    await actions().submitPreviewFeedback(tabId);
    const first = draft().submitted!.clientMessageId;
    actions().setPreviewFeedbackText(tabId, 'make it green');
    actions().settleSend(first, { outcome: 'sent' });
    expect(draft()).toEqual({ text: 'make it green', sending: false });
    await actions().submitPreviewFeedback(tabId);
    expect(send.mock.calls[1][1]?.clientMessageId).not.toBe(first);
  });

  it('ignores blank text', async () => {
    const send = vi.fn();
    actions().register(send, () => []);
    actions().setPreviewFeedbackText(tabId, '   ');
    await actions().submitPreviewFeedback(tabId);
    await settle();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('which selection goes with a message', () => {
  const composer = { workingDirectory: '/demo', livePreviewSelection: sent(95, 'Hours') };

  it('uses the current one for a new message and the pinned one when the caller has it', () => {
    expect(actions().resolveSendContext(composer, undefined)).toEqual(composer);
    expect(actions().resolveSendContext(composer, { livePreviewSelection: sent(42, 'Book') })?.livePreviewSelection).toEqual(sent(42, 'Book'));
    expect(actions().resolveSendContext(composer, { livePreviewSelection: null })).toEqual({ workingDirectory: '/demo' });
  });

  it('retries with the one the message was written about, or none', () => {
    actions().settleSend('message-1', { outcome: 'failed' }, sent(42, 'Book'));
    expect(actions().resolveSendContext(composer, { clientMessageId: 'message-1' })?.livePreviewSelection).toEqual(sent(42, 'Book'));
    expect(actions().resolveSendContext(composer, { clientMessageId: 'message-2' })).toEqual({ workingDirectory: '/demo' });
    actions().settleSend('message-1', { outcome: 'sent' }, sent(42, 'Book'));
    expect(actions().undeliveredSelections).toEqual({});
  });

  it('still knows it after the page reloads, until the message is delivered', async () => {
    const reloaded = async () => {
      vi.resetModules();
      return (await import('../../../src/renderer/stores/messageActionStore')).useMessageActionStore.getState();
    };
    actions().settleSend('message-1', { outcome: 'failed' }, sent(42, 'Book'));
    const after = await reloaded();
    expect(after.resolveSendContext(undefined, { clientMessageId: 'message-1' })?.livePreviewSelection).toEqual(sent(42, 'Book'));
    after.settleSend('message-1', { outcome: 'sent' }, sent(42, 'Book'));
    expect((await reloaded()).undeliveredSelections).toEqual({});
  });

  it('starts empty when what was saved cannot be read', async () => {
    for (const saved of ['{broken', 'null', '7']) {
      localStorage.setItem('neo-undelivered-selections', saved);
      vi.resetModules();
      const { useMessageActionStore: fresh } = await import('../../../src/renderer/stores/messageActionStore');
      expect(fresh.getState().undeliveredSelections).toEqual({});
    }
  });

  it('forgets the oldest ones that were never sent again', () => {
    for (let index = 0; index < 60; index += 1) actions().settleSend(`message-${index}`, { outcome: 'failed' }, sent(42, 'Book'));
    const kept = Object.keys(actions().undeliveredSelections);
    expect(kept).toHaveLength(50);
    expect(kept.at(-1)).toBe('message-59');
  });

  it('keeps the locality anchor and leaves an empty context empty', () => {
    const localityAnchor = { kind: 'slide', filePath: '/demo/deck.pptx', slideIndex: 1 } as never;
    expect(actions().resolveSendContext(undefined, { localityAnchor })).toEqual({ localityAnchor });
    expect(actions().resolveSendContext(undefined, undefined)).toBeUndefined();
  });
});
