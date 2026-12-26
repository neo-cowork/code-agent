// @vitest-environment jsdom
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { COMPOSER_DRAFT_ATTACHMENT_BUDGET_BYTES, COMPOSER_DRAFT_TOTAL_BUDGET_BYTES, UI } from '../../../src/shared/constants';
import type { MessageAttachment } from '../../../src/shared/contract';
import {
  COMPOSER_DRAFT_DEBOUNCE_MS,
  COMPOSER_DRAFT_SEND_TIMEOUT_MS,
  composerDraftStorageKey,
  createComposerDraftWriter,
  readComposerDraft,
  readComposerDraftEntries,
  readComposerDraftEntry,
} from '../../../src/renderer/components/features/chat/ChatInput/composerDraftStore';
import { useComposerDraftPersistence } from '../../../src/renderer/components/features/chat/ChatInput/useComposerDraftPersistence';
import { openInitialSession } from '../../../src/renderer/stores/sessionBootDraft';
import { ChatInput, type ChatInputHandle } from '../../../src/renderer/components/features/chat/ChatInput';
import ipcService from '../../../src/renderer/services/ipcService';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { useAppshotsStore } from '../../../src/renderer/stores/appshotsStore';
import { useComposerStore } from '../../../src/renderer/stores/composerStore';
import { useSessionStore, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { UnsentDraftNotice } from '../../../src/renderer/components/features/chat/ChatInput/UnsentDraftNotice';
import { ComposerDraftNotices } from '../../../src/renderer/components/features/chat/ChatInput/OfflinePendingSendNotice';
import { useOfflinePendingSend } from '../../../src/renderer/components/features/chat/ChatInput/useOfflinePendingSend';
import { clearOfflinePendingSend, writeOfflinePendingSend } from '../../../src/renderer/components/features/chat/ChatInput/offlinePendingSendStore';
import { useServerConnectionStore } from '../../../src/renderer/stores/serverConnectionStore';

let activeLocale: 'zh' | 'en' = 'zh';
vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => ({ t: activeLocale === 'en' ? en : zh, language: activeLocale }),
}));

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}

class FlushTarget {
  private listeners = new Set<() => void>();
  addEventListener(_type: string, listener: () => void): void { this.listeners.add(listener); }
  removeEventListener(_type: string, listener: () => void): void { this.listeners.delete(listener); }
  emit(): void { for (const listener of this.listeners) listener(); }
}

class VisibilityTarget extends FlushTarget {
  visibilityState = 'visible';
}

const SESSION_A = 'session-a';
const SESSION_B = 'session-b';
const KEY_A = composerDraftStorageKey(SESSION_A, false)!;
const KEY_B = composerDraftStorageKey(SESSION_B, false)!;

function DraftHarness({
  sessionId = SESSION_A,
  sessionless = false,
  scopeProjectId = null,
  clearOnSessionSwitch = false,
  pendingAttachment = null,
}: {
  sessionId?: string | null;
  sessionless?: boolean;
  scopeProjectId?: string | null;
  clearOnSessionSwitch?: boolean;
  pendingAttachment?: MessageAttachment | null;
}) {
  const [value, setValue] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const lastSessionRef = React.useRef(sessionId);
  React.useEffect(() => {
    if (!clearOnSessionSwitch || lastSessionRef.current === sessionId) return;
    lastSessionRef.current = sessionId;
    setValue('');
    setAttachments([]);
  }, [clearOnSessionSwitch, sessionId]);
  const draft = useComposerDraftPersistence({
    sessionId,
    sessionless,
    scopeProjectId,
    value,
    setValue,
    attachments,
    setAttachments,
  });
  return (
    <div>
      <ComposerDraftNotices
        visible
        offlineStatus="idle"
        suppressGenericDraftNotice={false}
        onCancelAutoSend={() => undefined}
        draftNotice={draft.notice}
        onPutBackDraft={draft.putBack}
        onDiscardDraft={draft.discard}
      />
      <div data-testid="composer-attachment-list">
        {attachments.map((att) => (
          <span key={att.id} data-testid={`attachment-chip-${att.name}`}>
            {att.name}
          </span>
        ))}
      </div>
      {pendingAttachment && (
        <button
          type="button"
          data-testid="attach-pending"
          onClick={() => setAttachments((prev) => [...prev, pendingAttachment])}
        >
          attach
        </button>
      )}
      <textarea
        data-testid="composer-draft-box"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
    </div>
  );
}

describe('composer draft store', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('debounces a write per session and does not store whitespace', () => {
    const storage = memoryStorage();
    const page = new FlushTarget();
    const visibility = new VisibilityTarget();
    const writer = createComposerDraftWriter({
      storage,
      pageTarget: page,
      visibilityTarget: visibility,
    });

    const homeKey = composerDraftStorageKey(null, false);
    expect(homeKey).toEqual(expect.stringMatching(/^neo\.composerDraft\.v1:/));
    if (!homeKey) throw new Error('home composer key missing');
    expect(homeKey).not.toBe(KEY_A);
    expect(composerDraftStorageKey(SESSION_A, true)).toBeNull();
    writer.flushNow(KEY_A, '   \n\t', () => false);
    expect(readComposerDraft(KEY_A, storage)).toBeNull();
    expect(storage.getItem(KEY_A)).toBeNull();

    writer.schedule(KEY_A, 'from A', () => false);
    act(() => { vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS - 1); });
    expect(readComposerDraft(KEY_A, storage)).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(readComposerDraft(KEY_A, storage)).toBe('from A');

    writer.schedule(KEY_B, 'from B', () => false);
    act(() => { vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_B, storage)).toBe('from B');
    expect(readComposerDraft(KEY_A, storage)).toBe('from A');

    writer.schedule(KEY_A, '   \n\t', () => false);
    act(() => { vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A, storage)).toBeNull();
    expect(storage.getItem(KEY_A)).toBeNull();

    writer.schedule(KEY_B, 'keep during send', () => false);
    act(() => { vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS); });
    writer.schedule(KEY_B, '   ', () => true);
    act(() => { vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_B, storage)).toBe('keep during send');

    writer.schedule(composerDraftStorageKey(null, true), 'sessionless', () => false);
    act(() => { vi.advanceTimersByTime(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(storage.getItem(homeKey)).toBeNull();

    writer.schedule(homeKey, 'home brief', () => false);
    page.emit();
    expect(readComposerDraft(homeKey, storage)).toBe('home brief');

    writer.schedule(homeKey, 'hidden brief', () => false);
    visibility.visibilityState = 'hidden';
    visibility.emit();
    expect(readComposerDraft(homeKey, storage)).toBe('hidden brief');
    writer.dispose();
  });
});

describe('useComposerDraftPersistence', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('stores a reference-only draft and preserves references on older entries', () => {
    const writer = createComposerDraftWriter();
    const sessions = [{ id: SESSION_B, title: 'Planning' }];
    const artifacts = [{ id: 'notes', sessionId: SESSION_B, name: 'notes.md' }];
    writer.flushNow(KEY_A, '', () => false, [], undefined, [
      { text: '', attachments: [], dropped: [], references: { artifacts } },
      { text: 'older text', attachments: [], dropped: [] },
    ], { sessions });
    expect(readComposerDraftEntries(KEY_A)).toEqual([
      { text: '', attachments: [], dropped: [], references: { sessions, artifacts: [] } },
      { text: '', attachments: [], dropped: [], references: { sessions: [], artifacts } },
      { text: 'older text', attachments: [], dropped: [] },
    ]);
    writer.dispose();
  });

  it('deletes the stored draft only after a successful send', async () => {
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) => useComposerDraftPersistence({
        sessionId: SESSION_A,
        sessionless: false,
        value,
        setValue: () => undefined,
      }),
      { initialProps: { value: 'keep until success' } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('keep until success');

    let resolveSend: (value: boolean) => void = () => undefined;
    const pendingSend = new Promise<boolean>((resolve) => { resolveSend = resolve; });
    let tracked: Promise<boolean | 'timeout'> = Promise.resolve(false);
    act(() => { tracked = result.current.trackSend(() => pendingSend); });
    expect(readComposerDraft(KEY_A)).toBe('keep until success');
    rerender({ value: '' });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('keep until success');
    await act(async () => {
      resolveSend(true);
      await tracked;
    });
    expect(readComposerDraft(KEY_A)).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBeNull();
  });

  it('keeps the stored draft when onSend returns false, throws, or times out', async () => {
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) => useComposerDraftPersistence({
        sessionId: SESSION_A,
        sessionless: false,
        value,
        setValue: () => undefined,
      }),
      { initialProps: { value: 'still here' } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });

    let resolveSend: (value: boolean) => void = () => undefined;
    const pendingSend = new Promise<boolean>((resolve) => { resolveSend = resolve; });
    let tracked: Promise<boolean | 'timeout'> = Promise.resolve(false);
    act(() => { tracked = result.current.trackSend(() => pendingSend); });
    rerender({ value: '' });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('still here');
    await act(async () => {
      resolveSend(false);
      await tracked;
    });
    expect(readComposerDraft(KEY_A)).toBe('still here');
    rerender({ value: 'still here' });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('still here');

    await expect(act(async () => {
      await result.current.trackSend(() => { throw new Error('send failed closed'); });
    })).rejects.toThrow('send failed closed');
    expect(readComposerDraft(KEY_A)).toBe('still here');

    let timed: Promise<boolean | 'timeout'> = Promise.resolve(false);
    act(() => { timed = result.current.trackSend(() => new Promise<boolean>(() => undefined)); });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SEND_TIMEOUT_MS); });
    await expect(timed).resolves.toBe('timeout');
    expect(readComposerDraft(KEY_A)).toBe('still here');
  });

  it('deletes the draft of the session that sent, not the one current when the send settles', async () => {
    const seeder = createComposerDraftWriter({ pageTarget: null, visibilityTarget: null });
    seeder.flushNow(KEY_B, 'beta text', () => false);
    seeder.dispose();

    const { result, rerender } = renderHook(
      ({ sessionId, value }: { sessionId: string; value: string }) => useComposerDraftPersistence({
        sessionId,
        sessionless: false,
        value,
        setValue: () => undefined,
      }),
      { initialProps: { sessionId: SESSION_A, value: 'alpha send' } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('alpha send');

    let resolveSend: (value: boolean) => void = () => undefined;
    const pendingSend = new Promise<boolean>((resolve) => { resolveSend = resolve; });
    let tracked: Promise<boolean | 'timeout'> = Promise.resolve(false);
    act(() => { tracked = result.current.trackSend(() => pendingSend); });
    // The optimistic clear already emptied the box; the user switches to
    // session B while the send from A is still in flight.
    rerender({ sessionId: SESSION_B, value: '' });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });

    await act(async () => {
      resolveSend(true);
      await tracked;
    });
    expect(readComposerDraft(KEY_A)).toBeNull();
    expect(readComposerDraft(KEY_B)).toBe('beta text');
    expect(result.current.notice?.preview).toBe('beta text');

    // Back on A the successful send is not offered again.
    rerender({ sessionId: SESSION_A, value: '' });
    expect(result.current.notice).toBeNull();
  });

  it('does not store queued-edit text or drop the idle draft when that edit ends', async () => {
    const { rerender } = renderHook(
      ({ value, suspend }: { value: string; suspend: boolean }) => useComposerDraftPersistence({
        sessionId: SESSION_A,
        sessionless: false,
        value,
        setValue: () => undefined,
        suspend,
      }),
      { initialProps: { value: 'idle brief', suspend: false } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('idle brief');

    rerender({ value: 'queued body that must stay out of the idle draft', suspend: true });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('idle brief');

    rerender({ value: '', suspend: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('idle brief');
  });

  it('flushes the previous session before the box is cleared', async () => {
    const { result, rerender } = renderHook(
      ({ sessionId, value }: { sessionId: string; value: string }) => useComposerDraftPersistence({
        sessionId,
        sessionless: false,
        value,
        setValue: () => undefined,
      }),
      { initialProps: { sessionId: SESSION_A, value: 'alpha text' } },
    );
    const seeder = createComposerDraftWriter({ pageTarget: null, visibilityTarget: null });
    seeder.flushNow(KEY_B, 'beta text', () => false);
    seeder.dispose();
    rerender({ sessionId: SESSION_B, value: 'alpha text' });
    rerender({ sessionId: SESSION_B, value: '' });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe('alpha text');
    expect(readComposerDraft(KEY_B)).toBe('beta text');
    expect(result.current.notice?.preview).toBe('beta text');
  });
});

describe('UnsentDraftNotice restart', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
  });

  const longText = `给 Neo 的长说明${'甲'.repeat(40)}`;

  async function typeAndUnmount(): Promise<void> {
    const view = render(<DraftHarness />);
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: longText } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    view.unmount();
  }

  it('shows the first 40 characters after remount, and put back fills the box', async () => {
    await typeAndUnmount();
    render(<DraftHarness />);
    const notice = screen.getByTestId('unsent-draft-notice');
    expect(notice.textContent).toContain('上次输入框里还有一段内容');
    expect(notice.textContent).toContain(longText.slice(0, 40));
    expect(notice.textContent).not.toContain(longText);

    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe(longText);
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
  });

  it('discard removes the stored draft and the notice', async () => {
    await typeAndUnmount();
    render(<DraftHarness />);
    fireEvent.click(screen.getByTestId('unsent-draft-discard'));
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
    expect(readComposerDraft(KEY_A)).toBeNull();
  });

  it('shows the card when boot adopts the home draft onto the already-mounted session', async () => {
    localStorage.setItem(composerDraftStorageKey(null, false)!, JSON.stringify({ v: 1, text: 'typed with no session' }));
    render(<DraftHarness sessionId="fresh-session" />);
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
    await act(async () => {
      await openInitialSession({
        sessions: [],
        isBlank: () => true,
        switchSession: async () => undefined,
        createSession: async () => ({ id: 'fresh-session' }),
      });
    });
    expect(screen.getByTestId('unsent-draft-notice')).toBeTruthy();
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe('typed with no session');
  });

  it('home key (no session): saves, restores on a fresh mount, and clears after a successful send', async () => {
    const HOME = composerDraftStorageKey(null, false)!;
    const first = renderHook(
      ({ value }: { value: string }) => useComposerDraftPersistence({
        sessionId: null, sessionless: false, value, setValue: () => undefined,
      }),
      { initialProps: { value: 'home task description' } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(HOME)).toBe('home task description');
    first.unmount();

    const setValue = vi.fn();
    const second = renderHook(() => useComposerDraftPersistence({
      sessionId: null, sessionless: false, value: '', setValue,
    }));
    expect(second.result.current.notice?.preview).toBe('home task description');
    act(() => { second.result.current.putBack(); });
    expect(setValue).toHaveBeenCalledWith('home task description');

    let tracked: Promise<boolean | 'timeout'> = Promise.resolve(false);
    act(() => { tracked = second.result.current.trackSend(() => Promise.resolve(true)); });
    await act(async () => { await tracked; });
    expect(readComposerDraft(HOME)).toBeNull();
    expect(second.result.current.notice).toBeNull();
  });
});

describe('project-page (sessionless) composer draft', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    localStorage.clear();
  });

  const type = async (text: string) => {
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: text } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
  };

  it('离开项目页再回来：同项目草稿可放回，其他项目看不到', async () => {
    const first = render(<DraftHarness sessionId={null} sessionless scopeProjectId="proj-1" />);
    await type('很长的周报草稿');
    first.unmount();

    render(<DraftHarness sessionId={null} sessionless scopeProjectId="proj-1" />);
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe('很长的周报草稿');
    cleanup();

    render(<DraftHarness sessionId={null} sessionless scopeProjectId="proj-2" />);
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
    // 首页草稿键不受影响
    expect(readComposerDraft(composerDraftStorageKey(null, false))).toBeNull();
  });

  it('发送成功后清掉项目草稿；无项目 id 的 sessionless 仍不落盘', async () => {
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) => useComposerDraftPersistence({
        sessionId: null,
        sessionless: true,
        scopeProjectId: 'proj-1',
        value,
        setValue: () => undefined,
      }),
      { initialProps: { value: '发出去的内容' } },
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    const key = composerDraftStorageKey(null, true, 'proj-1')!;
    expect(readComposerDraft(key)).toBe('发出去的内容');
    await act(async () => { await result.current.trackSend(() => true); });
    rerender({ value: '' });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(key)).toBeNull();
    expect(composerDraftStorageKey(null, true)).toBeNull();
  });
});

function makeImageAttachment(
  id: string,
  name: string,
  dataBytes = 64,
): MessageAttachment {
  const payload = `data:image/png;base64,${'A'.repeat(dataBytes)}`;
  return {
    id,
    type: 'image',
    category: 'image',
    name,
    size: dataBytes,
    mimeType: 'image/png',
    data: payload,
    thumbnail: 'data:image/png;base64,AAAA',
  };
}

describe('composer draft v2 attachments', () => {
  beforeEach(() => {
    activeLocale = 'zh';
    vi.useFakeTimers();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    activeLocale = 'zh';
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('saves and restores text + attachment across a session switch', async () => {
    const shot = makeImageAttachment('att-1', 'shot.png', 128);
    const view = render(
      <DraftHarness sessionId={SESSION_A} clearOnSessionSwitch pendingAttachment={shot} />,
    );

    fireEvent.change(screen.getByTestId('composer-draft-box'), {
      target: { value: '附件草稿复测1113' },
    });
    fireEvent.click(screen.getByTestId('attach-pending'));
    expect(screen.getByTestId('attachment-chip-shot.png')).toBeTruthy();

    // Switch to session B before debounce fires: pre-switch flush writes v2 draft to KEY_A
    view.rerender(
      <DraftHarness sessionId={SESSION_B} clearOnSessionSwitch pendingAttachment={shot} />,
    );
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByTestId('attachment-chip-shot.png')).toBeNull();

    const rawStored = localStorage.getItem(KEY_A);
    expect(rawStored).toBeTruthy();
    const parsed = JSON.parse(rawStored!);
    expect(parsed).toMatchObject({
      v: 2,
      text: '附件草稿复测1113',
      attachments: [expect.objectContaining({ id: 'att-1', name: 'shot.png' })],
    });

    // Switch back to session A: notice shows text preview + attachment name, putBack restores both
    view.rerender(
      <DraftHarness sessionId={SESSION_A} clearOnSessionSwitch pendingAttachment={shot} />,
    );
    const notice = screen.getByTestId('unsent-draft-notice');
    expect(notice.textContent).toContain('附件草稿复测1113');
    expect(notice.textContent).toContain('shot.png');

    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe('附件草稿复测1113');
    expect(screen.getByTestId('attachment-chip-shot.png')).toBeTruthy();
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
  });

  it('saves and restores an attachment-only draft across a session switch (zh and en)', async () => {
    const diagram = makeImageAttachment('att-only', 'diagram.png', 96);
    const view = render(
      <DraftHarness sessionId={SESSION_A} clearOnSessionSwitch pendingAttachment={diagram} />,
    );
    fireEvent.click(screen.getByTestId('attach-pending'));

    // Switch away with empty text: attachment-only flush must persist
    view.rerender(
      <DraftHarness sessionId={SESSION_B} clearOnSessionSwitch pendingAttachment={diagram} />,
    );
    expect(readComposerDraftEntry(KEY_A)).toMatchObject({
      text: '',
      attachments: [expect.objectContaining({ id: 'att-only', name: 'diagram.png' })],
      dropped: [],
    });

    // Switch back: zh notice names the attachment, putBack restores it while keeping text empty
    view.rerender(
      <DraftHarness sessionId={SESSION_A} clearOnSessionSwitch pendingAttachment={diagram} />,
    );
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain('diagram.png');

    activeLocale = 'en';
    view.rerender(
      <DraftHarness sessionId={SESSION_A} clearOnSessionSwitch pendingAttachment={diagram} />,
    );
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain('1 unsent attachment: diagram.png');

    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe('');
    expect(screen.getByTestId('attachment-chip-diagram.png')).toBeTruthy();
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
  });

  it('places over-budget attachments in dropped, names them in the notice, and restores fitting ones', async () => {
    const smallFirst = makeImageAttachment('small-1', 'small-first.png', 200);
    const overBudget = makeImageAttachment(
      'oversize-1',
      'oversize-board.png',
      COMPOSER_DRAFT_ATTACHMENT_BUDGET_BYTES + 1024,
    );
    const smallSecond = makeImageAttachment('small-2', 'small-second.png', 200);

    const setValue = vi.fn();
    const setAttachments = vi.fn();
    const { result, rerender } = renderHook(
      ({ sessionId, value, attachments }: { sessionId: string; value: string; attachments: MessageAttachment[] }) =>
        useComposerDraftPersistence({
          sessionId,
          sessionless: false,
          value,
          setValue,
          attachments,
          setAttachments,
        }),
      {
        initialProps: {
          sessionId: SESSION_A,
          value: '月度复盘说明',
          attachments: [smallFirst, overBudget, smallSecond],
        },
      },
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    const entry = readComposerDraftEntry(KEY_A);
    expect(entry?.attachments.map((att) => att.name)).toEqual(['small-first.png', 'small-second.png']);
    expect(entry?.dropped).toEqual(['oversize-board.png']);

    rerender({ sessionId: SESSION_B, value: '', attachments: [] });
    rerender({ sessionId: SESSION_A, value: '', attachments: [] });
    expect(result.current.notice).toMatchObject({
      preview: '月度复盘说明',
      attachmentNames: ['small-first.png', 'small-second.png'],
      droppedNames: ['oversize-board.png'],
    });

    const noticeView = render(
      <UnsentDraftNotice
        preview={result.current.notice!.preview}
        attachmentNames={result.current.notice!.attachmentNames}
        droppedNames={result.current.notice!.droppedNames}
        onPutBack={result.current.putBack}
        onDiscard={result.current.discard}
      />,
    );
    const noticeText = screen.getByTestId('unsent-draft-notice').textContent ?? '';
    expect(noticeText).toContain('small-first.png');
    expect(noticeText).toContain('small-second.png');
    expect(noticeText).toContain('oversize-board.png');
    expect(noticeText).toContain('没能保存或恢复');

    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect(setValue).toHaveBeenCalledWith('月度复盘说明');
    expect(setAttachments).toHaveBeenCalledWith([smallFirst, smallSecond]);
    noticeView.unmount();
  });

  it('retries without attachments and records dropped names when setItem throws on quota', async () => {
    const rawMap = new Map<string, string>();
    let setItemCalls = 0;
    const quotaStorage = {
      getItem: (k: string) => rawMap.get(k) ?? null,
      setItem: (k: string, v: string) => {
        setItemCalls += 1;
        if (v.includes('data:image/png')) {
          const err = new Error('QuotaExceededError');
          err.name = 'QuotaExceededError';
          throw err;
        }
        rawMap.set(k, v);
      },
      removeItem: (k: string) => { rawMap.delete(k); },
    };

    const writer = createComposerDraftWriter({
      storage: quotaStorage,
      pageTarget: null,
      visibilityTarget: null,
    });
    const attA = makeImageAttachment('q-1', 'report-a.png', 128);
    const attB = makeImageAttachment('q-2', 'report-b.png', 128);
    writer.flushNow(KEY_A, '保留正文', () => false, [attA, attB]);
    writer.dispose();

    expect(setItemCalls).toBe(2);
    const fallbackEntry = readComposerDraftEntry(KEY_A, quotaStorage);
    expect(fallbackEntry).toEqual({
      text: '保留正文',
      attachments: [],
      dropped: ['report-a.png', 'report-b.png'],
    });

    // Also drive the real hook with an attachment-only draft hitting localStorage quota: never silent
    const realSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, k: string, v: string) {
      if (v.includes('data:image/png')) {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      }
      realSetItem.call(this, k, v);
    });

    const view = render(
      <DraftHarness sessionId={SESSION_A} clearOnSessionSwitch pendingAttachment={attA} />,
    );
    fireEvent.click(screen.getByTestId('attach-pending'));
    view.rerender(
      <DraftHarness sessionId={SESSION_B} clearOnSessionSwitch pendingAttachment={attA} />,
    );
    view.rerender(
      <DraftHarness sessionId={SESSION_A} clearOnSessionSwitch pendingAttachment={attA} />,
    );

    const notice = screen.getByTestId('unsent-draft-notice');
    expect(notice.textContent).toContain('report-a.png');
    expect(notice.textContent).toContain('没能保存或恢复');
    expect(screen.queryByTestId('unsent-draft-put-back')).toBeNull();
    fireEvent.click(screen.getByTestId('unsent-draft-discard'));
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
  });

  it('caps stored and restored attachments at UI.MAX_ATTACHMENTS (10) without duplicates', () => {
    const storage = memoryStorage();
    const writer = createComposerDraftWriter({
      storage,
      pageTarget: null,
      visibilityTarget: null,
    });
    const twelve = Array.from({ length: UI.MAX_ATTACHMENTS + 2 }, (_, idx) =>
      makeImageAttachment(`cap-${idx + 1}`, `shot-${idx + 1}.png`, 32),
    );
    writer.flushNow(KEY_A, '十二张图', () => false, twelve);
    writer.dispose();

    const stored = readComposerDraftEntry(KEY_A, storage);
    expect(stored?.attachments).toHaveLength(UI.MAX_ATTACHMENTS);
    expect(stored?.dropped).toEqual(['shot-11.png', 'shot-12.png']);

    // Put back into a composer that already holds 3 attachments (1 shared + 2 new): dedupes and caps at 10
    const realWriter = createComposerDraftWriter({ pageTarget: null, visibilityTarget: null });
    realWriter.flushNow(KEY_A, '', () => false, twelve.slice(0, 9));
    realWriter.dispose();

    const existing = [
      twelve[0], // duplicate of shot-1.png
      makeImageAttachment('existing-a', 'existing-a.png', 32),
      makeImageAttachment('existing-b', 'existing-b.png', 32),
    ];
    const setAttachments = vi.fn();
    const { result } = renderHook(() =>
      useComposerDraftPersistence({
        sessionId: SESSION_A,
        sessionless: false,
        value: '',
        setValue: () => undefined,
        attachments: existing,
        setAttachments,
      }),
    );

    act(() => { result.current.putBack(); });
    expect(setAttachments).toHaveBeenCalledTimes(1);
    const merged = setAttachments.mock.calls[0][0] as MessageAttachment[];
    expect(merged).toHaveLength(UI.MAX_ATTACHMENTS);
    const names = merged.map((att) => att.name);
    expect(new Set(names).size).toBe(UI.MAX_ATTACHMENTS);
    expect(names.slice(0, 3)).toEqual(['shot-1.png', 'existing-a.png', 'existing-b.png']);
  });

  it('names an unreadable stored attachment as not restored and puts back only the valid one', () => {
    const good = makeImageAttachment('good-1', 'good-shot.png', 64);
    const noData = { ...makeImageAttachment('bad-1', 'broken-shot.png', 64), data: '' };
    const wrongShape = { id: 'bad-2', type: 'file', name: 'C:\\tmp\\old-report.pdf' };
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: '继续写', attachments: [good, noData, wrongShape] }));

    const setValue = vi.fn();
    const setAttachments = vi.fn();
    const { result } = renderHook(() =>
      useComposerDraftPersistence({
        sessionId: SESSION_A, sessionless: false, value: '', setValue, attachments: [], setAttachments,
      }),
    );
    expect(result.current.notice).toMatchObject({
      preview: '继续写',
      attachmentNames: ['good-shot.png'],
      droppedNames: ['broken-shot.png', 'old-report.pdf'],
    });
    const view = render(
      <UnsentDraftNotice
        preview={result.current.notice!.preview}
        attachmentNames={result.current.notice!.attachmentNames}
        droppedNames={result.current.notice!.droppedNames}
        onPutBack={result.current.putBack}
        onDiscard={result.current.discard}
      />,
    );
    const text = screen.getByTestId('unsent-draft-notice').textContent ?? '';
    expect(text).toContain('broken-shot.png');
    expect(text).toContain('old-report.pdf');
    expect(text).not.toContain('tmp');
    expect(text).toContain('没能保存或恢复');
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect(setAttachments).toHaveBeenCalledWith([good]);
    view.unmount();
  });

  it('shares one total budget across sessions: a later session cannot push stored drafts past it', async () => {
    const perDraftBytes = 1_200_000; // fits the per-session budget; two fit the 3 MiB total, a third does not
    const writer = createComposerDraftWriter({ pageTarget: null, visibilityTarget: null });
    writer.flushNow(KEY_A, '', () => false, [makeImageAttachment('a1', 'a.png', perDraftBytes)]);
    writer.flushNow(KEY_B, '', () => false, [makeImageAttachment('b1', 'b.png', perDraftBytes)]);
    const keyC = composerDraftStorageKey('session-c', false)!;
    writer.flushNow(keyC, '第三个会话', () => false, [makeImageAttachment('c1', 'c.png', perDraftBytes)]);
    writer.dispose();

    expect(readComposerDraftEntry(KEY_A)?.attachments.map((att) => att.name)).toEqual(['a.png']);
    expect(readComposerDraftEntry(KEY_B)?.attachments.map((att) => att.name)).toEqual(['b.png']);
    // C no longer fits the shared total: named in dropped, never silent
    const total = [KEY_A, KEY_B, keyC].reduce((sum, k) => sum + (localStorage.getItem(k) ?? '').length, 0);
    expect(total).toBeLessThanOrEqual(COMPOSER_DRAFT_TOTAL_BUDGET_BYTES + 4096);
    const c = readComposerDraftEntry(keyC);
    expect(c?.text).toBe('第三个会话');
    expect(c?.attachments).toEqual([]);
    expect(c?.dropped).toEqual(['c.png']);
  });

  it('keeps v1 drafts readable and restorable through the hook', () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 1, text: '旧版 v1 纯文本草稿' }));
    expect(readComposerDraft(KEY_A)).toBe('旧版 v1 纯文本草稿');

    render(<DraftHarness sessionId={SESSION_A} />);
    const notice = screen.getByTestId('unsent-draft-notice');
    expect(notice.textContent).toContain('旧版 v1 纯文本草稿');
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe('旧版 v1 纯文本草稿');
  });

  it('deletes text+attachment draft on successful send and keeps both on failure or timeout', async () => {
    const shot = makeImageAttachment('send-att', 'send-proof.png', 96);
    const { result, rerender } = renderHook(
      ({ value, attachments }: { value: string; attachments: MessageAttachment[] }) =>
        useComposerDraftPersistence({
          sessionId: SESSION_A,
          sessionless: false,
          value,
          setValue: () => undefined,
          attachments,
          setAttachments: () => undefined,
        }),
      { initialProps: { value: '发送前草稿', attachments: [shot] } },
    );

    // Failed send: optimistic clear empties value & attachments, failure keeps v2 entry intact
    let resolveFail: (ok: boolean) => void = () => undefined;
    let trackedFail: Promise<boolean | 'timeout'> = Promise.resolve(false);
    act(() => {
      trackedFail = result.current.trackSend(() => new Promise<boolean>((r) => { resolveFail = r; }));
    });
    rerender({ value: '', attachments: [] });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    await act(async () => {
      resolveFail(false);
      await trackedFail;
    });
    expect(readComposerDraftEntry(KEY_A)).toMatchObject({
      text: '发送前草稿',
      attachments: [expect.objectContaining({ name: 'send-proof.png' })],
    });
    expect(result.current.notice?.attachmentNames).toEqual(['send-proof.png']);

    // Restore and test timeout: still keeps draft
    rerender({ value: '发送前草稿', attachments: [shot] });
    let trackedTimeout: Promise<boolean | 'timeout'> = Promise.resolve(false);
    act(() => {
      trackedTimeout = result.current.trackSend(() => new Promise<boolean>(() => undefined));
    });
    rerender({ value: '', attachments: [] });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SEND_TIMEOUT_MS); });
    await expect(trackedTimeout).resolves.toBe('timeout');
    expect(readComposerDraftEntry(KEY_A)?.attachments).toHaveLength(1);

    // Restore and succeed: removes whole localStorage entry
    rerender({ value: '发送前草稿', attachments: [shot] });
    let trackedOk: Promise<boolean | 'timeout'> = Promise.resolve(false);
    act(() => { trackedOk = result.current.trackSend(() => Promise.resolve(true)); });
    rerender({ value: '', attachments: [] });
    await act(async () => { await trackedOk; });
    expect(localStorage.getItem(KEY_A)).toBeNull();
    expect(readComposerDraftEntry(KEY_A)).toBeNull();
  });

  it('adopts an attachment-only home draft onto a freshly created session at cold boot', async () => {
    const shot = makeImageAttachment('home-att', 'home-shot.png', 64);
    const seeder = createComposerDraftWriter({ pageTarget: null, visibilityTarget: null });
    seeder.flushNow(composerDraftStorageKey(null, false), '', () => false, [shot]);
    seeder.dispose();

    render(<DraftHarness sessionId="boot-created" />);
    await act(async () => {
      await openInitialSession({
        sessions: [],
        isBlank: () => true,
        switchSession: async () => undefined,
        createSession: async () => ({ id: 'boot-created' }),
      });
    });
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain('home-shot.png');
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect(screen.getByTestId('attachment-chip-home-shot.png')).toBeTruthy();
  });

  it('preserves unclaimed stored draft on stray input+delete until put-back+clear or discard', async () => {
    const fullDraft = 'Community book club moved to Saturday 3pm due to rain; enter via South Gate and pick up seat numbers.';
    const seed = () => localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: fullDraft }));

    // (a) reload with stored draft -> type 'x' then delete to empty without put-back -> survives debounce, pagehide, remount
    seed();
    const first = render(<DraftHarness />);
    expect(screen.getByTestId('unsent-draft-notice')).toBeTruthy();
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: 'x' } });
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: '' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    first.unmount();
    expect(readComposerDraft(KEY_A)).toBe(fullDraft);

    const second = render(<DraftHarness />);
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(fullDraft.slice(0, 30));
    expect(readComposerDraft(KEY_A)).toBe(fullDraft);

    // (b) click put-back then clear -> after debounce, stored draft is removed
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe(fullDraft);
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: '' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    expect(localStorage.getItem(KEY_A)).toBeNull();
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
    second.unmount();

    // (c) click discard -> stored draft is removed immediately
    seed();
    render(<DraftHarness />);
    fireEvent.click(screen.getByTestId('unsent-draft-discard'));
    expect(localStorage.getItem(KEY_A)).toBeNull();
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();

    // Only an empty write may be suppressed by the guard
    const store = memoryStorage();
    const writer = createComposerDraftWriter({ storage: store, delayMs: 50, pageTarget: null, visibilityTarget: null });
    writer.flushNow(KEY_A, 'older draft', () => false);
    writer.flushNow(KEY_A, fullDraft, () => false, [], () => true);
    expect(store.getItem(KEY_A)).toContain(fullDraft);
    writer.flushNow(KEY_A, '', () => false, [], () => true);
    expect(store.getItem(KEY_A)).toContain(fullDraft);
    writer.flushNow(KEY_A, '', () => false, [], () => false);
    expect(store.getItem(KEY_A)).toBeNull();
    writer.dispose();
  });

  it('keeps the replacement when a send fails before debounce without refilling the box', async () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: 'Earlier invitation' }));
    const { result, rerender } = renderHook((value: string) => useComposerDraftPersistence({
      sessionId: SESSION_A, sessionless: false, value, setValue: () => undefined,
    }), { initialProps: '' });
    rerender('Meet at the South Gate on Saturday.');
    let send!: Promise<boolean | 'timeout'>;
    act(() => { send = result.current.trackSend(() => false); });
    rerender('');
    await act(async () => { await send; });
    expect(readComposerDraft(KEY_A)).toBe('Meet at the South Gate on Saturday.');
    expect(result.current.notice?.preview).toBe('Meet at the South Gate on Saturday.');
  });

  it.each([0, 500])('keeps an unrefilled failed goal after stray input and a %i ms pause', async (pause) => {
    const goal = '/goal Plan our book club meeting';
    const { result, rerender } = renderHook((value: string) => useComposerDraftPersistence({
      sessionId: SESSION_A, sessionless: false, value, setValue: () => undefined,
    }), { initialProps: goal });
    act(() => { result.current.noteOptimisticClear(null); });
    rerender('');
    act(() => { result.current.noteSendSettled('failure'); });
    expect(result.current.notice?.text).toBe(goal);
    rerender('x');
    await act(async () => { await vi.advanceTimersByTimeAsync(pause); });
    if (pause) expect(readComposerDraft(KEY_A)).toBe('x');
    rerender('');
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe(goal);
    expect(result.current.notice?.text).toBe(goal);
  });

  it.each([0, 500])('puts back the previewed replacement after queued editing at %i ms', async (pause) => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: 'Earlier invitation' }));
    const replacement = 'Meet at the station.';
    const setValue = vi.fn();
    const { result, rerender } = renderHook(({ value, suspend }) => useComposerDraftPersistence({
      sessionId: SESSION_A, sessionless: false, value, setValue, suspend,
    }), { initialProps: { value: '', suspend: false } });
    rerender({ value: replacement, suspend: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(pause); });
    rerender({ value: 'Queued message', suspend: true });
    rerender({ value: '', suspend: false });
    expect(readComposerDraft(KEY_A)).toBe(replacement);
    expect(result.current.notice?.preview).toBe(replacement);
    act(() => { result.current.putBack(); });
    expect(setValue).toHaveBeenCalledWith(replacement);
    rerender({ value: setValue.mock.calls[0][0], suspend: false });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBe(replacement);
  });

  it.each(['schedule', 'oversize'])('clears a rollback even when storage differs (%s)', async (mode) => {
    const body = 'Prepare the weekly report';
    const command = mode === 'schedule' ? `/schedule ${body}` : body;
    const attachments = mode === 'schedule' ? [] : [
      makeImageAttachment('large', 'chart.png', COMPOSER_DRAFT_ATTACHMENT_BUDGET_BYTES + 1024),
    ];
    const { result, rerender } = renderHook(({ value, files }) => useComposerDraftPersistence({
      sessionId: SESSION_A, sessionless: false, value, attachments: files, setValue: () => undefined,
    }), { initialProps: { value: body, files: attachments } });
    act(() => { result.current.noteOptimisticClear(mode === 'schedule' ? command : undefined); });
    rerender({ value: '', files: [] });
    act(() => { result.current.noteSendSettled('failure'); });
    expect(readComposerDraftEntry(KEY_A)).toMatchObject({ text: body, attachments: [] });
    rerender({ value: command, files: attachments });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    rerender({ value: '', files: [] });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBeNull();
    expect(result.current.notice).toBeNull();
  });

  it.each(['edited', 'reconciled'])('does not resurrect a failed send after rollback (%s)', async (mode) => {
    const { result, rerender } = renderHook((value: string) => useComposerDraftPersistence({
      sessionId: SESSION_A, sessionless: false, value, setValue: () => undefined,
    }), { initialProps: 'Meet at the library.' });
    act(() => { result.current.noteOptimisticClear(); });
    rerender('');
    act(() => { result.current.noteSendSettled('failure'); });
    rerender('Meet at the library.');
    if (mode === 'edited') {
      rerender('Meet at the station.');
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
      expect(readComposerDraft(KEY_A)).toBe('Meet at the station.');
    } else {
      localStorage.removeItem(KEY_A);
    }
    rerender('');
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    expect(readComposerDraft(KEY_A)).toBeNull();
    expect(result.current.notice).toBeNull();
  });

  it('can put back the original in memory if restoring storage fails', async () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: 'Earlier invitation' }));
    render(<DraftHarness />);
    const box = screen.getByTestId('composer-draft-box') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: 'x' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    fireEvent.change(box, { target: { value: '' } });
    expect(readComposerDraft(KEY_A)).toBe('x');
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect(box.value).toBe('Earlier invitation');
  });

  it.each([500, 2000])('restores the unclaimed draft after a %i ms pause and backspace', async (pause) => {
    const original = 'Our book club has moved to Saturday afternoon. Please meet at the library entrance.';
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: original }));
    const first = render(<DraftHarness />);
    const box = screen.getByTestId('composer-draft-box');
    fireEvent.change(box, { target: { value: 'x' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(pause); });
    expect(readComposerDraft(KEY_A)).toBe('x');
    fireEvent.change(box, { target: { value: '' } });
    expect(readComposerDraft(KEY_A)).toBe(original);
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(original.slice(0, 30));
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    first.unmount();
    render(<DraftHarness />);
    expect(readComposerDraft(KEY_A)).toBe(original);
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(original.slice(0, 30));
  });

  it.each(['debounce', 'pagehide', 'switch'])('saves a replacement over an unclaimed draft on %s', async (flush) => {
    const replacement = 'Please bring your library card and meet at the South Gate on Saturday afternoon.';
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: 'Earlier invitation' }));
    const first = render(<DraftHarness clearOnSessionSwitch />);
    expect(screen.getByTestId('unsent-draft-notice')).toBeTruthy();
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: replacement } });
    if (flush === 'switch') {
      first.rerender(<DraftHarness sessionId={SESSION_B} clearOnSessionSwitch />);
      expect(localStorage.getItem(KEY_B)).toBeNull();
    } else if (flush === 'pagehide') {
      act(() => { window.dispatchEvent(new Event('pagehide')); });
    } else {
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    }
    expect(readComposerDraft(KEY_A)).toBe(replacement);
    expect(readComposerDraftEntries(KEY_A).map((entry) => entry.text)).toEqual([replacement, 'Earlier invitation']);
    if (flush === 'debounce') {
      fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: '' } });
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
      expect(readComposerDraft(KEY_A)).toBe('Earlier invitation');
      expect(screen.getByTestId('unsent-draft-notice').textContent).toContain('Earlier invitation');
      return;
    }
    first.unmount();
    render(<DraftHarness />);
    const notices = screen.getAllByTestId('unsent-draft-notice');
    expect(notices).toHaveLength(2);
    expect(notices[0].textContent).toContain(replacement.slice(0, 40));
    expect(notices[1].textContent).toContain('Earlier invitation');
    fireEvent.click(within(notices[0]).getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe(replacement);
  });
});

describe('keep both unhandled older draft and newly typed draft', () => {
  const OLDER_TEXT = "Remind the book club that Saturday's meeting moved to 3 pm at the South Gate.";
  const NEWER_TEXT = 'Draft a thank-you note to the library for lending us the room.';

  beforeEach(() => {
    activeLocale = 'zh';
    vi.useFakeTimers();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    activeLocale = 'zh';
    vi.restoreAllMocks();
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
  });

  // 验收①: refresh (debounce), page close (pagehide), chat switch (key-change)
  it('① refresh (debounce): keeps both drafts newest first when new text is not cleared', async () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: OLDER_TEXT }));
    const first = render(<DraftHarness />);
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: NEWER_TEXT } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    const rawBefore = localStorage.getItem(KEY_A) ?? '';
    expect(rawBefore).toContain(NEWER_TEXT);
    expect(rawBefore).toContain(OLDER_TEXT);
    first.unmount();

    render(<DraftHarness />);
    const rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain(NEWER_TEXT.slice(0, 40));
    expect(rows[1].textContent).toContain(OLDER_TEXT.slice(0, 40));
  });

  it('① page close (pagehide): keeps both drafts newest first before debounce fires', () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: OLDER_TEXT }));
    const first = render(<DraftHarness />);
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: NEWER_TEXT } });
    act(() => { window.dispatchEvent(new Event('pagehide')); });
    const rawBefore = localStorage.getItem(KEY_A) ?? '';
    expect(rawBefore).toContain(NEWER_TEXT);
    expect(rawBefore).toContain(OLDER_TEXT);
    first.unmount();

    render(<DraftHarness />);
    const rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain(NEWER_TEXT.slice(0, 40));
    expect(rows[1].textContent).toContain(OLDER_TEXT.slice(0, 40));
  });

  it('① chat switch (key-change): keeps both drafts newest first without leaking to the target chat', () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: OLDER_TEXT }));
    const view = render(<DraftHarness sessionId={SESSION_A} clearOnSessionSwitch />);
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: NEWER_TEXT } });
    view.rerender(<DraftHarness sessionId={SESSION_B} clearOnSessionSwitch />);
    expect(localStorage.getItem(KEY_B)).toBeNull();
    const rawBefore = localStorage.getItem(KEY_A) ?? '';
    expect(rawBefore).toContain(NEWER_TEXT);
    expect(rawBefore).toContain(OLDER_TEXT);

    view.rerender(<DraftHarness sessionId={SESSION_A} clearOnSessionSwitch />);
    const rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain(NEWER_TEXT.slice(0, 40));
    expect(rows[1].textContent).toContain(OLDER_TEXT.slice(0, 40));
  });

  // 验收②: per-row Discard and Put Back (with attachments)
  it.each([0, 1])('② discard on row %i deletes only that draft and the other survives remount', (discardIndex) => {
    localStorage.setItem(KEY_A, JSON.stringify({
      v: 2,
      text: NEWER_TEXT,
      older: [{ text: OLDER_TEXT }],
    }));
    const first = render(<DraftHarness />);
    const rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    fireEvent.click(within(rows[discardIndex]).getByTestId('unsent-draft-discard'));

    const survivor = discardIndex === 0 ? OLDER_TEXT : NEWER_TEXT;
    const removed = discardIndex === 0 ? NEWER_TEXT : OLDER_TEXT;
    expect(screen.getAllByTestId('unsent-draft-notice')).toHaveLength(1);
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(survivor.slice(0, 40));
    expect(readComposerDraftEntries(KEY_A).map((entry) => entry.text)).toEqual([survivor]);

    first.unmount();
    render(<DraftHarness />);
    const afterRemount = screen.getAllByTestId('unsent-draft-notice');
    expect(afterRemount).toHaveLength(1);
    expect(afterRemount[0].textContent).toContain(survivor.slice(0, 40));
    expect(afterRemount[0].textContent).not.toContain(removed.slice(0, 20));
  });

  it.each([0, 1])('② put back on row %i restores exact text and attachments while preserving the other row', (putBackIndex) => {
    const newerAtt = makeImageAttachment('new-att', 'library-card.png', 96);
    const olderAtt = makeImageAttachment('old-att', 'south-gate-map.png', 96);
    localStorage.setItem(KEY_A, JSON.stringify({
      v: 2,
      text: NEWER_TEXT,
      attachments: [newerAtt],
      older: [{ text: OLDER_TEXT, attachments: [olderAtt] }],
    }));
    render(<DraftHarness />);
    const rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('library-card.png');
    expect(rows[1].textContent).toContain('south-gate-map.png');

    fireEvent.click(within(rows[putBackIndex]).getByTestId('unsent-draft-put-back'));
    const chosenText = putBackIndex === 0 ? NEWER_TEXT : OLDER_TEXT;
    const chosenAtt = putBackIndex === 0 ? 'library-card.png' : 'south-gate-map.png';
    const otherText = putBackIndex === 0 ? OLDER_TEXT : NEWER_TEXT;
    const otherAtt = putBackIndex === 0 ? 'south-gate-map.png' : 'library-card.png';

    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe(chosenText);
    expect(screen.getByTestId(`attachment-chip-${chosenAtt}`)).toBeTruthy();
    expect(screen.queryByTestId(`attachment-chip-${otherAtt}`)).toBeNull();
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();

    // Clearing the chosen draft promotes the other draft back into the bar.
    expect(readComposerDraftEntries(KEY_A).map((entry) => entry.text)).toEqual([chosenText, otherText]);
  });

  // 验收③: normal send success/failure/timeout + offline send replay/reconcile/failure
  it('③ normal send: success keeps older draft; failure and timeout keep both drafts', async () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: OLDER_TEXT }));
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) => useComposerDraftPersistence({
        sessionId: SESSION_A,
        sessionless: false,
        value,
        setValue: () => undefined,
      }),
      { initialProps: { value: '' } },
    );

    // Type new text over unclaimed older draft
    rerender({ value: NEWER_TEXT });

    // Failure keeps both
    let failTracked!: Promise<boolean | 'timeout'>;
    act(() => { failTracked = result.current.trackSend(() => Promise.resolve(false)); });
    rerender({ value: '' });
    await act(async () => { await failTracked; });
    expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([NEWER_TEXT, OLDER_TEXT]);
    expect(result.current.notice?.items.map((item) => item.text)).toEqual([NEWER_TEXT, OLDER_TEXT]);

    // Rollback + timeout keeps both
    rerender({ value: NEWER_TEXT });
    let timeoutTracked!: Promise<boolean | 'timeout'>;
    act(() => { timeoutTracked = result.current.trackSend(() => new Promise<boolean>(() => undefined)); });
    rerender({ value: '' });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SEND_TIMEOUT_MS); });
    await expect(timeoutTracked).resolves.toBe('timeout');
    expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([NEWER_TEXT, OLDER_TEXT]);

    // Rollback + success removes only the sent draft and offers the older draft again
    rerender({ value: NEWER_TEXT });
    let okTracked!: Promise<boolean | 'timeout'>;
    act(() => { okTracked = result.current.trackSend(() => Promise.resolve(true)); });
    rerender({ value: '' });
    await act(async () => { await okTracked; });
    expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([OLDER_TEXT]);
    expect(result.current.notice?.items.map((item) => item.text)).toEqual([OLDER_TEXT]);
  });

  it('③ offline send: reconciliation and replay remove only the sent draft; failed replay keeps both', async () => {
    vi.useRealTimers();
    const prevOnline = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    useServerConnectionStore.setState({ status: 'ok', eventStreamRevision: 1 });
    useSessionStore.setState({
      sessions: [],
      currentSessionId: SESSION_A,
      messages: [],
      isHydratingSession: false,
      isLoading: false,
    });

    try {
      // Case A: offline send failed, then reconciled in restored history -> removes only sent text, older draft offered again
      localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: OLDER_TEXT }));
      const replaySpy = vi.fn(async () => true);

      function OfflineDraftHarness({ triggerOfflineFail }: { triggerOfflineFail?: () => void }) {
        const [value, setValue] = useState('');
        const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
        const replayRef = React.useRef(replaySpy);
        replayRef.current = replaySpy;
        const draft = useComposerDraftPersistence({
          sessionId: SESSION_A,
          sessionless: false,
          value,
          setValue,
          attachments,
          setAttachments,
        });
        const offline = useOfflinePendingSend({
          sessionId: SESSION_A,
          sessionless: false,
          value,
          attachments,
          setValue,
          setAttachments,
          replayRef,
          onDiscardDraft: draft.discard,
          onClaimRestoredDraft: draft.claimRestoredDraft,
        });
        React.useEffect(() => {
          if (!triggerOfflineFail) return;
          // Expose hook actions via data button clicks below
        }, [triggerOfflineFail]);
        return (
          <div>
            <ComposerDraftNotices
              visible
              offlineStatus={offline.status}
              suppressGenericDraftNotice={offline.suppressGenericDraftNotice}
              onCancelAutoSend={offline.cancelAutoSend}
              draftNotice={draft.notice}
              onPutBackDraft={draft.putBack}
              onDiscardDraft={offline.discardWithDraft}
            />
            <textarea
              data-testid="offline-draft-box"
              value={value}
              onChange={(event) => setValue(event.target.value)}
            />
            <button
              type="button"
              data-testid="simulate-offline-fail"
              onClick={() => {
                draft.noteOptimisticClear(value);
                draft.noteSendSettled('failure');
                offline.recordOfflineFailure({
                  text: value,
                  clientMessageId: 'offline-msg-1',
                  composerAttachments: [],
                });
              }}
            >
              fail-offline
            </button>
            <button
              type="button"
              data-testid="simulate-replay-ok"
              onClick={() => {
                draft.noteOptimisticClear(value);
                setValue('');
                draft.noteSendSettled('success');
              }}
            >
              replay-ok
            </button>
          </div>
        );
      }

      const view = render(<OfflineDraftHarness />);
      expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(OLDER_TEXT.slice(0, 40));

      // User types new text and offline send fails -> both drafts kept in storage
      fireEvent.change(screen.getByTestId('offline-draft-box'), { target: { value: NEWER_TEXT } });
      fireEvent.click(screen.getByTestId('simulate-offline-fail'));
      expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([NEWER_TEXT, OLDER_TEXT]);
      expect(screen.getByTestId('offline-pending-send-notice')).toBeTruthy();

      // Server history now contains offline-msg-1 (reconciled without resending) -> removes only NEWER_TEXT, offers OLDER_TEXT
      await act(async () => {
        useSessionStore.setState({
          messages: [{ id: 'offline-msg-1', role: 'user', content: NEWER_TEXT, timestamp: Date.now() }],
        });
      });
      expect(replaySpy).not.toHaveBeenCalled();
      expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([OLDER_TEXT]);
      expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(OLDER_TEXT.slice(0, 40));
      expect((screen.getByTestId('offline-draft-box') as HTMLTextAreaElement).value).toBe('');
      view.unmount();

      // Case B: offline auto-replay fails -> both drafts stay stored; replay succeeds -> only sent removed
      sessionStorage.clear();
      localStorage.clear();
      useSessionStore.setState({ messages: [] });
      useServerConnectionStore.setState({ status: 'ok', eventStreamRevision: 1 });
      localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: OLDER_TEXT }));

      const replayFail = vi.fn(async () => false);
      replaySpy.mockImplementation(replayFail);
      const view2 = render(<OfflineDraftHarness />);
      fireEvent.change(screen.getByTestId('offline-draft-box'), { target: { value: NEWER_TEXT } });
      fireEvent.click(screen.getByTestId('simulate-offline-fail'));
      expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([NEWER_TEXT, OLDER_TEXT]);

      // Trigger reconnect -> auto-replay runs and returns false -> both drafts kept
      await act(async () => {
        useServerConnectionStore.setState({ status: 'ok', eventStreamRevision: 2 });
      });
      expect(replayFail).toHaveBeenCalledTimes(1);
      expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([NEWER_TEXT, OLDER_TEXT]);
      expect(screen.getByTestId('offline-pending-send-notice').getAttribute('data-offline-send-state')).toBe('replay_failed');

      // User retries manually and succeeds -> NEWER_TEXT removed, OLDER_TEXT offered
      fireEvent.click(screen.getByTestId('simulate-replay-ok'));
      expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([OLDER_TEXT]);
      view2.unmount();
    } finally {
      if (prevOnline) Object.defineProperty(navigator, 'onLine', prevOnline);
      useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [] });
    }
  });

  // 验收④: three drafts, deduplication, over-budget multi-draft, v1/v2 compatibility
  it('④ three unhandled drafts in a row are all recoverable (showing at most two at a time)', async () => {
    const d1 = 'First draft: book club meeting at South Gate.';
    const d2 = 'Second draft: thank-you note to the library.';
    const d3 = 'Third draft: ask neighbors about Saturday chairs.';

    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: d1 }));
    const first = render(<DraftHarness />);
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: d2 } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    first.unmount();

    const second = render(<DraftHarness />);
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: d3 } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    second.unmount();

    expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual([d3, d2, d1]);

    // Mount shows top 2 (d3, d2); discarding d3 reveals d2 and d1; discarding d2 leaves d1 recoverable
    render(<DraftHarness />);
    let rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain(d3.slice(0, 40));
    expect(rows[1].textContent).toContain(d2.slice(0, 40));

    fireEvent.click(within(rows[0]).getByTestId('unsent-draft-discard'));
    rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain(d2.slice(0, 40));
    expect(rows[1].textContent).toContain(d1.slice(0, 40));

    fireEvent.click(within(rows[0]).getByTestId('unsent-draft-discard'));
    rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain(d1.slice(0, 40));

    fireEvent.click(within(rows[0]).getByTestId('unsent-draft-put-back'));
    expect((screen.getByTestId('composer-draft-box') as HTMLTextAreaElement).value).toBe(d1);
  });

  it('④ identical content is stored once without treating user typing as an explicit put-back', async () => {
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: 'hello' }));
    const first = render(<DraftHarness />);
    const box = screen.getByTestId('composer-draft-box') as HTMLTextAreaElement;

    // Typing identical text stores it once (storage-level dedupe), but does NOT claim/delete the older draft
    fireEvent.change(box, { target: { value: 'hello' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual(['hello']);

    // Continuing to type "hello world" preserves the unhandled "hello" behind it
    fireEvent.change(box, { target: { value: 'hello world' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual(['hello world', 'hello']);

    // Clearing back to empty restores "hello" rather than deleting it
    fireEvent.change(box, { target: { value: '' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual(['hello']);
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain('hello');
    first.unmount();

    // Direct paste of identical text followed by clear also keeps the unhandled draft
    const second = render(<DraftHarness />);
    const box2 = screen.getByTestId('composer-draft-box') as HTMLTextAreaElement;
    fireEvent.change(box2, { target: { value: 'hello' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    fireEvent.change(box2, { target: { value: '' } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    expect(readComposerDraftEntries(KEY_A).map((e) => e.text)).toEqual(['hello']);
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain('hello');
    second.unmount();
  });

  it('④ over-budget multi-draft drops attachments first, names them in the bar, and loses no text', async () => {
    const oldBig = makeImageAttachment('old-big', 'old-poster.png', 1_200_000);
    const newBig = makeImageAttachment('new-big', 'new-banner.png', 1_200_000);
    localStorage.setItem(KEY_A, JSON.stringify({
      v: 2,
      text: OLDER_TEXT,
      attachments: [oldBig],
    }));

    const first = render(<DraftHarness pendingAttachment={newBig} />);
    fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: NEWER_TEXT } });
    fireEvent.click(screen.getByTestId('attach-pending'));
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    first.unmount();

    const entries = readComposerDraftEntries(KEY_A);
    expect(entries).toHaveLength(2);
    expect(entries[0].text).toBe(NEWER_TEXT);
    expect(entries[0].attachments.map((a) => a.name)).toEqual(['new-banner.png']);
    expect(entries[1].text).toBe(OLDER_TEXT);
    expect(entries[1].attachments).toEqual([]);
    expect(entries[1].dropped).toEqual(['old-poster.png']);

    render(<DraftHarness />);
    const rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('new-banner.png');
    expect(rows[1].textContent).toContain(OLDER_TEXT.slice(0, 40));
    expect(rows[1].textContent).toContain('old-poster.png');
    expect(rows[1].textContent).toContain('没能保存或恢复');
  });

  it('④ preserves legacy v1 and v2 entries when new text is typed without clearing', async () => {
    const legacyAtt = makeImageAttachment('v2-att', 'notes.png', 64);
    for (const [label, seed] of [
      ['v1', JSON.stringify({ v: 1, text: OLDER_TEXT })],
      ['v2', JSON.stringify({ v: 2, text: OLDER_TEXT, attachments: [legacyAtt] })],
    ] as const) {
      localStorage.clear();
      localStorage.setItem(KEY_A, seed);
      const first = render(<DraftHarness />);
      fireEvent.change(screen.getByTestId('composer-draft-box'), { target: { value: NEWER_TEXT } });
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
      first.unmount();

      render(<DraftHarness />);
      const rows = screen.getAllByTestId('unsent-draft-notice');
      expect(rows).toHaveLength(2);
      expect(rows[0].textContent).toContain(NEWER_TEXT.slice(0, 40));
      expect(rows[1].textContent).toContain(OLDER_TEXT.slice(0, 40));
      if (label === 'v2') expect(rows[1].textContent).toContain('notes.png');
      cleanup();
    }
  });

  it('④ failed write leaves older draft intact in storage and usable in memory', async () => {
    const initialRaw = JSON.stringify({ v: 2, text: OLDER_TEXT });
    localStorage.setItem(KEY_A, initialRaw);
    render(<DraftHarness />);
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    });
    const box = screen.getByTestId('composer-draft-box') as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: NEWER_TEXT } });
    await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
    // Previous stored form untouched
    expect(localStorage.getItem(KEY_A)).toBe(initialRaw);

    // Clearing the box keeps older draft actionable in memory even while setItem still throws
    fireEvent.change(box, { target: { value: '' } });
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(OLDER_TEXT.slice(0, 40));
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect(box.value).toBe(OLDER_TEXT);
    setItemSpy.mockRestore();
  });
});

// FB-2582: Settings -> back unmounts and remounts the real ChatInput. The unsent text must come back
// into the box, with no timer advance in between (the 400 ms debounce must not lose it).
describe('ChatInput keeps unsent text across an in-app unmount/remount (FB-2582)', () => {
  const makeSession = (id: string, messageCount = 0): SessionWithMeta => ({
    id,
    title: id,
    modelConfig: { provider: 'openai', model: 'gpt-5' },
    createdAt: 1,
    updatedAt: 1,
    messageCount,
    turnCount: 0,
  } as SessionWithMeta);
  const showSession = (id: string, messageCount = 0) => useSessionStore.setState({
    sessions: [makeSession(id, messageCount)],
    currentSessionId: id,
    messages: [],
  });
  const editor = () => screen.getByTestId('chat-composer-textarea');
  const typeText = (text: string) => {
    editor().textContent = text;
    const selection = window.getSelection()!;
    selection.selectAllChildren(editor());
    selection.collapseToEnd();
    fireEvent.input(editor());
  };
  const onSend = async () => true;

  beforeEach(() => {
    localStorage.clear();
    activeLocale = 'zh';
    useComposerStore.setState({ pendingComposerPrefill: null, pendingCommand: null });
    useAppshotsStore.getState().clear();
    vi.spyOn(ipcService, 'invokeDomain').mockImplementation((domain: string, action: string) => {
      if (domain === IPC_DOMAINS.QUEUED_INPUT && action === 'list') return Promise.resolve([]);
      return Promise.reject(new Error('no bridge'));
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.clear();
    useSessionStore.setState({ sessions: [], currentSessionId: null, messages: [] });
  });

  it('offers both reference types from a draft and sends them in the composer envelope', async () => {
    showSession(SESSION_A);
    const sessions = [{ id: SESSION_B, title: 'Planning chat' }];
    const artifacts = [{ id: 'plan', sessionId: SESSION_B, name: 'plan.md' }];
    localStorage.setItem(KEY_A, JSON.stringify({ v: 2, text: 'Continue planning', references: { sessions, artifacts } }));
    const submit = vi.fn(async () => true);
    render(<ChatInput onSend={submit} />);
    expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(zh.chatInput.unsentDraftReferences);
    fireEvent.click(screen.getByTestId('unsent-draft-put-back'));
    expect(editor().textContent).toContain('Planning chat');
    expect(editor().textContent).toContain('plan.md');
    await act(async () => fireEvent.keyDown(editor(), { key: 'Enter', keyCode: 13 }));
    expect(submit).toHaveBeenCalledOnce();
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({ sessionReferences: sessions, artifactReferences: artifacts }),
    }));
    expect(readComposerDraftEntries(KEY_A)).toEqual([]);
  });

  it('② text typed right before unmount (no timer advance) is back in the box after remount', () => {
    showSession('rt-quick');
    const first = render(<ChatInput onSend={onSend} />);
    typeText('这是一份还没写完的社区义卖物品清单，先列桌椅和价签。');
    first.unmount();
    render(<ChatInput onSend={onSend} />);
    expect(editor().textContent).toBe('这是一份还没写完的社区义卖物品清单，先列桌椅和价签。');
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
  });

  it('③ an existing session with messages keeps the draft too', () => {
    showSession('rt-existing', 6);
    const first = render(<ChatInput onSend={onSend} />);
    typeText('接着上一轮再补一条');
    first.unmount();
    render(<ChatInput onSend={onSend} />);
    expect(editor().textContent).toBe('接着上一轮再补一条');
  });

  it('③ pre-filled example text survives the roundtrip', () => {
    showSession('rt-prefill');
    const first = render(<ChatInput onSend={onSend} />);
    act(() => { useComposerStore.getState().setPendingComposerPrefill({ text: '帮我围绕这个主题定一套内容战役方案' }); });
    expect(editor().textContent).toBe('帮我围绕这个主题定一套内容战役方案');
    first.unmount();
    render(<ChatInput onSend={onSend} />);
    expect(editor().textContent).toBe('帮我围绕这个主题定一套内容战役方案');
  });

  it('④ a fresh mount without a roundtrip still shows the put-back bar and an empty box', () => {
    showSession('rt-cold');
    localStorage.setItem(KEY_COLD, JSON.stringify({ v: 2, text: '上次没发出去的话' }));
    render(<ChatInput onSend={onSend} />);
    expect(editor().textContent).toBe('');
    expect(screen.getByTestId('unsent-draft-notice')).toBeTruthy();
  });

  it.each(['', '周六下午三点在南门集合'])('④ opening Settings with input %j restores new input or keeps the old notice', (input) => {
    showSession('rt-cold');
    localStorage.setItem(KEY_COLD, JSON.stringify({ v: 2, text: '上次没发出去的话' }));
    const first = render(<ChatInput onSend={onSend} />);
    if (input) typeText(input);
    first.unmount();
    expect(readComposerDraft(KEY_COLD)).toBe(input || '上次没发出去的话');
    render(<ChatInput onSend={onSend} />);
    expect(editor().textContent).toBe(input);
    expect(Boolean(screen.queryByTestId('unsent-draft-notice'))).toBe(!input);
  });

  it.each([false, true])('④ after a successful send the remount is empty (unclaimed draft: %s)', async (unclaimed) => {
    showSession('rt-sent');
    if (unclaimed) {
      localStorage.setItem(composerDraftStorageKey('rt-sent', false)!, JSON.stringify({ v: 2, text: '上次没发出去的话' }));
    }
    const first = render(<ChatInput onSend={onSend} />);
    typeText('这条会发出去');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria })); });
    first.unmount();
    render(<ChatInput onSend={onSend} />);
    expect(editor().textContent).toBe('');
    if (unclaimed) {
      const notice = screen.getByTestId('unsent-draft-notice');
      expect(notice.textContent).toContain('上次没发出去的话');
      expect(notice.textContent).not.toContain('这条会发出去');
    } else {
      expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
    }
  });

  it.each([
    { kind: 'command chip', count: 1, success: true },
    { kind: 'command chip', count: 2, success: true },
    { kind: 'screenshot only', count: 1, success: true },
    { kind: 'screenshot only', count: 2, success: true },
    { kind: 'command chip', count: 2, success: false },
  ])('empty composer send ($kind, drafts=$count, success=$success) preserves every unhandled row', async ({ kind, count, success }) => {
    const sid = 'rt-empty-send';
    const key = composerDraftStorageKey(sid, false)!;
    const texts = ['NEW two', 'OLD one'].slice(0, count);
    const stored = JSON.stringify({
      v: 2,
      text: texts[0],
      ...(count > 1 ? { older: texts.slice(1).map((text) => ({ text })) } : {}),
    });
    localStorage.setItem(key, stored);
    showSession(sid);

    const submit = vi.fn(async () => success);
    const expectRows = () => {
      const rows = screen.getAllByTestId('unsent-draft-notice');
      expect(rows).toHaveLength(count);
      rows.forEach((row, index) => expect(row.textContent).toContain(texts[index]));
    };
    render(<ChatInput onSend={submit} />);
    expectRows();

    const screenshot = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
    act(() => {
      if (kind === 'command chip') {
        useComposerStore.getState().setPendingCommand({ id: 'workflow', name: 'workflow' });
      } else {
        useAppshotsStore.getState().setPending({
          requestId: 'empty-send-capture',
          appName: 'Test window',
          screenshotPath: '/tmp/empty-send-capture.png',
          screenshotDataUrl: screenshot,
          textSource: 'none',
          windowFrame: { x: 0, y: 0, width: 10, height: 10 },
          capturedAtMs: 100,
        }, sid);
      }
    });
    expectRows();
    await act(async () => {
      if (kind === 'command chip') {
        fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      } else {
        fireEvent.keyDown(editor(), { key: 'Enter' });
      }
    });

    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(expect.objectContaining(kind === 'command chip'
      ? { content: '/workflow' }
      : {
        content: expect.stringContaining('<appshot '),
        attachments: [expect.objectContaining({ type: 'image', data: screenshot })],
      }));
    expect(readComposerDraftEntries(key).map((entry) => entry.text)).toEqual(texts);
    expect(localStorage.getItem(key)).toBe(stored);
    if (success) expect(editor().textContent).toBe('');
    else expect(useComposerStore.getState().pendingCommand?.id).toBe('workflow');
    expectRows();
  });

  it('real ChatInput renders both rows and supports row-level put-back and discard without editing ChatInput', () => {
    showSession('rt-multi');
    const key = composerDraftStorageKey('rt-multi', false)!;
    localStorage.setItem(key, JSON.stringify({
      v: 2,
      text: '第二段新草稿',
      older: [{ text: '第一段旧草稿' }],
    }));
    render(<ChatInput onSend={onSend} />);
    const rows = screen.getAllByTestId('unsent-draft-notice');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('第二段新草稿');
    expect(rows[1].textContent).toContain('第一段旧草稿');

    // Click put-back on row 1 (older) via ComposerDraftNotices -> ChatInput
    fireEvent.click(within(rows[1]).getByTestId('unsent-draft-put-back'));
    expect(editor().textContent).toBe('第一段旧草稿');
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();

    // Clear the box -> row 0 (newer) is still preserved and offered; discarding it empties storage
    typeText('');
    const remaining = screen.getAllByTestId('unsent-draft-notice');
    expect(remaining).toHaveLength(1);
    expect(remaining[0].textContent).toContain('第二段新草稿');
    fireEvent.click(within(remaining[0]).getByTestId('unsent-draft-discard'));
    expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('④ switching to another session does not carry the text over', () => {
    showSession('rt-a');
    const first = render(<ChatInput onSend={onSend} />);
    typeText('只属于 A');
    first.unmount();
    showSession('rt-b');
    render(<ChatInput onSend={onSend} />);
    expect(editor().textContent).toBe('');
  });

  it.each([false, true])('clearing a saved follow-up during a send does not bring it back (older draft: %s)', async (hasOlder) => {
    vi.useFakeTimers();
    const sid = 'rt-clear-follow-up';
    const key = composerDraftStorageKey(sid, false)!;
    const older = 'Keep this earlier draft';
    const sent = 'Message being sent';
    const followUp = 'Follow-up I am deleting';
    const pending = Promise.withResolvers<boolean>();
    const parked = hasOlder ? [older] : [];
    const storedTexts = () => readComposerDraftEntries(key).map((entry) => entry.text);
    if (hasOlder) localStorage.setItem(key, JSON.stringify({ v: 2, text: older }));
    showSession(sid);
    try {
      const first = render(<ChatInput onSend={() => pending.promise} />);
      typeText(sent);
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      expect(editor().textContent).toBe('');
      typeText(followUp);
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
      expect(storedTexts()).toEqual([followUp, sent, ...parked]);
      typeText('');
      expect(storedTexts()).toEqual([sent, ...parked]);
      expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
      await act(async () => { pending.resolve(true); });
      expect(storedTexts()).toEqual(parked);
      if (hasOlder) expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(older);
      else expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
      first.unmount();
      render(<ChatInput onSend={onSend} />);
      expect(editor().textContent).toBe('');
      expect(storedTexts()).toEqual(parked);
      expect(screen.queryByText(followUp, { exact: false })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  // G1 regression: typing follow-up text while a send is still in flight must keep both
  // the follow-up text and the unhandled older draft, and remove only the sent draft.
  it('G1 (a) deferred send: next text typed quickly, send settles, then more typing keeps older draft', async () => {
    vi.useFakeTimers();
    try {
      const sid = 'rt-inflight-fast';
      const key = composerDraftStorageKey(sid, false)!;
      localStorage.setItem(key, JSON.stringify({ v: 2, text: 'OLD unhandled draft' }));
      showSession(sid);

      let resolveSend!: (ok: boolean) => void;
      const deferredSend = () => new Promise<boolean>((resolve) => { resolveSend = resolve; });
      const first = render(<ChatInput onSend={deferredSend} />);
      expect(screen.getByTestId('unsent-draft-notice').textContent).toContain('OLD unhandled draft');

      typeText('SENT message');
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(['SENT message', 'OLD unhandled draft']);

      // Type quickly before debounce fires, then resolve send as success
      typeText('NEXT mess');
      await act(async () => {
        resolveSend(true);
        await Promise.resolve();
      });
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(['NEXT mess', 'OLD unhandled draft']);

      // Keep typing and wait past debounce
      typeText('NEXT message goes on');
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(['NEXT message goes on', 'OLD unhandled draft']);

      // Simulate fresh page (clear Settings roundtrip marker via unmount-with-empty or cold mount check)
      first.unmount();
      // Fresh mount in a new session view or after reload: readComposerDraftEntries must have both and not SENT
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(['NEXT message goes on', 'OLD unhandled draft']);
      // Clear roundtrip marker by mounting empty after clearing: verify cold-boot bar offers both
      const { clearComposerDraftRoundtrip } = await import('../../../src/renderer/components/features/chat/ChatInput/composerDraftStore');
      clearComposerDraftRoundtrip(key);
      render(<ChatInput onSend={onSend} />);
      const rows = screen.getAllByTestId('unsent-draft-notice');
      expect(rows).toHaveLength(2);
      expect(rows[0].textContent).toContain('NEXT message goes on');
      expect(rows[1].textContent).toContain('OLD unhandled draft');
      expect(rows.map((r) => r.textContent).join(' ')).not.toContain('SENT message');
    } finally {
      vi.useRealTimers();
    }
  });

  it('G1 (b) deferred send: next text typed, pause > 400 ms, then send settles removes only sent text', async () => {
    vi.useFakeTimers();
    try {
      const sid = 'rt-inflight-pause';
      const key = composerDraftStorageKey(sid, false)!;
      localStorage.setItem(key, JSON.stringify({ v: 2, text: 'OLD unhandled draft' }));
      showSession(sid);

      let resolveSend!: (ok: boolean) => void;
      const deferredSend = () => new Promise<boolean>((resolve) => { resolveSend = resolve; });
      const first = render(<ChatInput onSend={deferredSend} />);

      typeText('SENT message');
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      typeText('NEXT after pause');
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual([
        'NEXT after pause',
        'SENT message',
        'OLD unhandled draft',
      ]);

      await act(async () => {
        resolveSend(true);
        await Promise.resolve();
      });
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(['NEXT after pause', 'OLD unhandled draft']);

      // More typing keeps both
      typeText('NEXT after pause continued');
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(['NEXT after pause continued', 'OLD unhandled draft']);

      first.unmount();
      const { clearComposerDraftRoundtrip } = await import('../../../src/renderer/components/features/chat/ChatInput/composerDraftStore');
      clearComposerDraftRoundtrip(key);
      render(<ChatInput onSend={onSend} />);
      const rows = screen.getAllByTestId('unsent-draft-notice');
      expect(rows).toHaveLength(2);
      expect(rows[0].textContent).toContain('NEXT after pause continued');
      expect(rows[1].textContent).toContain('OLD unhandled draft');
    } finally {
      vi.useRealTimers();
    }
  });

  it('G1 (c) deferred send: next text typed, pause > 400 ms, send settles, remount with no further typing', async () => {
    vi.useFakeTimers();
    try {
      const sid = 'rt-inflight-no-extra-key';
      const key = composerDraftStorageKey(sid, false)!;
      localStorage.setItem(key, JSON.stringify({ v: 2, text: 'OLD unhandled draft' }));
      showSession(sid);

      let resolveSend!: (ok: boolean) => void;
      const deferredSend = () => new Promise<boolean>((resolve) => { resolveSend = resolve; });
      const first = render(<ChatInput onSend={deferredSend} />);

      typeText('SENT message');
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      typeText('NEXT without extra typing');
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });

      await act(async () => {
        resolveSend(true);
        await Promise.resolve();
      });
      // Immediately stored without any further keystroke
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(['NEXT without extra typing', 'OLD unhandled draft']);

      first.unmount();
      const { clearComposerDraftRoundtrip } = await import('../../../src/renderer/components/features/chat/ChatInput/composerDraftStore');
      clearComposerDraftRoundtrip(key);
      render(<ChatInput onSend={onSend} />);
      const rows = screen.getAllByTestId('unsent-draft-notice');
      expect(rows).toHaveLength(2);
      expect(rows[0].textContent).toContain('NEXT without extra typing');
      expect(rows[1].textContent).toContain('OLD unhandled draft');
      expect(rows.map((r) => r.textContent).join(' ')).not.toContain('SENT message');
    } finally {
      vi.useRealTimers();
    }
  });

  it('G1 (d) deferred send: switching chats while send is in flight removes only the sent draft on the sending chat', async () => {
    vi.useFakeTimers();
    try {
      const sidA = 'rt-inflight-switch-a';
      const sidB = 'rt-inflight-switch-b';
      const keyA = composerDraftStorageKey(sidA, false)!;
      const keyB = composerDraftStorageKey(sidB, false)!;
      localStorage.setItem(keyA, JSON.stringify({ v: 2, text: 'OLD on A' }));
      localStorage.setItem(keyB, JSON.stringify({ v: 2, text: 'EXISTING on B' }));
      useSessionStore.setState({
        sessions: [makeSession(sidA), makeSession(sidB)],
        currentSessionId: sidA,
        messages: [],
      });

      let resolveSend!: (ok: boolean) => void;
      const deferredSend = () => new Promise<boolean>((resolve) => { resolveSend = resolve; });
      const view = render(<ChatInput onSend={deferredSend} />);

      typeText('SENT on A');
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      typeText('NEXT on A before switch');
      // Switch to B while send from A is still pending
      act(() => { useSessionStore.setState({ currentSessionId: sidB }); });
      expect(readComposerDraftEntries(keyA).map((e) => e.text)).toEqual(['NEXT on A before switch', 'SENT on A', 'OLD on A']);

      await act(async () => {
        resolveSend(true);
        await Promise.resolve();
      });
      // Sending chat A lost ONLY 'SENT on A'; B is completely untouched
      expect(readComposerDraftEntries(keyA).map((e) => e.text)).toEqual(['NEXT on A before switch', 'OLD on A']);
      expect(readComposerDraftEntries(keyB).map((e) => e.text)).toEqual(['EXISTING on B']);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  // G2 regression: when a send fails, rejects, or times out while the user already typed
  // follow-up text, rollback puts the sent text back in the box and MUST keep the displaced
  // follow-up text (plus any older draft) in storage and recoverable after a cold remount.
  it.each([
    ['false', false, true],
    ['false', true, true],
    ['reject', false, true],
    ['reject', true, true],
    ['timeout', false, true],
    ['timeout', true, true],
    ['false', true, false],
  ] as const)(
    'G2 failed send (%s, pauseOver400ms=%s, hasOlder=%s): rollback preserves follow-up and older drafts',
    async (failureMode, pauseOver400ms, hasOlder) => {
      vi.useFakeTimers();
      try {
        const sid = `rt-g2-${failureMode}-${pauseOver400ms ? 'long' : 'short'}-${hasOlder ? 'older' : 'noolder'}`;
        const key = composerDraftStorageKey(sid, false)!;
        const OLD = 'OLD unhandled draft';
        const SENT = 'SENT message';
        const NEXT = 'NEXT follow-up message';
        if (hasOlder) {
          localStorage.setItem(key, JSON.stringify({ v: 2, text: OLD }));
        }
        showSession(sid);

        let resolveSend!: (ok: boolean) => void;
        let rejectSend!: (err: Error) => void;
        const deferredSend = () => new Promise<boolean>((resolve, reject) => {
          resolveSend = resolve;
          rejectSend = reject;
        });

        const first = render(<ChatInput onSend={deferredSend} />);
        typeText(SENT);
        fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));

        if (failureMode === 'timeout') {
          if (pauseOver400ms) {
            typeText(NEXT);
            await act(async () => { await vi.advanceTimersByTimeAsync(600); });
            expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(
              hasOlder ? [NEXT, SENT, OLD] : [NEXT, SENT],
            );
            await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SEND_TIMEOUT_MS - 600); });
          } else {
            // Type NEXT 200 ms before timeout so timeout fires before NEXT's 400 ms debounce
            await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_SEND_TIMEOUT_MS - 200); });
            typeText(NEXT);
            await act(async () => { await vi.advanceTimersByTimeAsync(200); });
          }
        } else {
          typeText(NEXT);
          if (pauseOver400ms) {
            await act(async () => { await vi.advanceTimersByTimeAsync(600); });
            expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(
              hasOlder ? [NEXT, SENT, OLD] : [NEXT, SENT],
            );
          }
          await act(async () => {
            if (failureMode === 'false') {
              resolveSend(false);
            } else {
              rejectSend(new Error('network error'));
            }
            await Promise.resolve();
            await Promise.resolve();
          });
        }

        // Rollback restored SENT to the box; wait past 400 ms debounce and verify NEXT + OLD are preserved
        expect(editor().textContent).toBe(SENT);
        await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 200); });
        const expectedOrder = hasOlder ? [SENT, NEXT, OLD] : [SENT, NEXT];
        expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(expectedOrder);

        // Cold remount: handle rows one by one and confirm every single draft is recoverable
        first.unmount();
        const { clearComposerDraftRoundtrip } = await import('../../../src/renderer/components/features/chat/ChatInput/composerDraftStore');
        clearComposerDraftRoundtrip(key);
        render(<ChatInput onSend={onSend} />);

        let rows = screen.getAllByTestId('unsent-draft-notice');
        expect(rows).toHaveLength(2);
        expect(rows[0].textContent).toContain(SENT);
        expect(rows[1].textContent).toContain(NEXT);

        // Discard SENT -> reveals NEXT (and OLD when present)
        fireEvent.click(within(rows[0]).getByTestId('unsent-draft-discard'));
        rows = screen.getAllByTestId('unsent-draft-notice');
        expect(rows).toHaveLength(hasOlder ? 2 : 1);
        expect(rows[0].textContent).toContain(NEXT);
        if (hasOlder) expect(rows[1].textContent).toContain(OLD);

        // Put back NEXT -> fills box with NEXT
        fireEvent.click(within(rows[0]).getByTestId('unsent-draft-put-back'));
        expect(editor().textContent).toBe(NEXT);

        if (hasOlder) {
          // Clear NEXT -> OLD is still offered and put-backable
          typeText('');
          rows = screen.getAllByTestId('unsent-draft-notice');
          expect(rows).toHaveLength(1);
          expect(rows[0].textContent).toContain(OLD);
          fireEvent.click(within(rows[0]).getByTestId('unsent-draft-put-back'));
          expect(editor().textContent).toBe(OLD);
        }
      } finally {
        vi.useRealTimers();
      }
    },
  );

  // I1 regression: two overlapping sends in the same chat must track their snapshots
  // independently so an earlier in-flight send is never surfaced as unsent when a later
  // send finishes first, and is removed from storage once it succeeds.
  it.each([false, true])(
    'I1 overlapping sends in ChatInput (hasOlder=%s): A pending, B succeeds, then A succeeds leaves no ghost draft',
    async (hasOlder) => {
      const sid = `rt-i1-overlap-${hasOlder ? 'older' : 'empty'}`;
      const key = composerDraftStorageKey(sid, false)!;
      const OLD = 'OLD unhandled draft';
      const FIRST = 'First in-flight message A';
      const SECOND = 'Second message B';
      if (hasOlder) {
        localStorage.setItem(key, JSON.stringify({ v: 2, text: OLD }));
      }
      showSession(sid);

      const resolvers: Array<(ok: boolean) => void> = [];
      const controlledSend = () => new Promise<boolean>((resolve) => {
        resolvers.push(resolve);
      });

      const first = render(<ChatInput onSend={controlledSend} />);

      // Send A (stays pending)
      typeText(FIRST);
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      expect(resolvers).toHaveLength(1);
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(
        hasOlder ? [FIRST, OLD] : [FIRST],
      );

      // While A is still pending, type and send B
      typeText(SECOND);
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      expect(resolvers).toHaveLength(2);
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(
        hasOlder ? [SECOND, FIRST, OLD] : [SECOND, FIRST],
      );

      // B settles first (success) while A is still in flight
      await act(async () => {
        resolvers[1](true);
        await Promise.resolve();
        await Promise.resolve();
      });
      // A is still in flight: MUST NOT appear in the unsent-draft notice bar, and only B was removed
      expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(
        hasOlder ? [FIRST, OLD] : [FIRST],
      );

      // Now A settles (success) -> A must be removed too
      await act(async () => {
        resolvers[0](true);
        await Promise.resolve();
        await Promise.resolve();
      });
      if (hasOlder) {
        expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual([OLD]);
        const rows = screen.getAllByTestId('unsent-draft-notice');
        expect(rows).toHaveLength(1);
        expect(rows[0].textContent).toContain(OLD);
        expect(rows[0].textContent).not.toContain(FIRST);
        expect(rows[0].textContent).not.toContain(SECOND);
      } else {
        expect(localStorage.getItem(key)).toBeNull();
        expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
      }

      // Cold remount confirms nothing ghosted in localStorage
      first.unmount();
      render(<ChatInput onSend={onSend} />);
      if (hasOlder) {
        const rows = screen.getAllByTestId('unsent-draft-notice');
        expect(rows).toHaveLength(1);
        expect(rows[0].textContent).toContain(OLD);
      } else {
        expect(screen.queryByTestId('unsent-draft-notice')).toBeNull();
      }
    },
  );

  it('I1 overlapping sends out-of-order: A succeeds before B fails while C is typed — never resurrects A or drops B/C/OLD', async () => {
    vi.useFakeTimers();
    try {
      const sid = 'rt-i1-ooo-fail';
      const key = composerDraftStorageKey(sid, false)!;
      const OLD = 'OLD draft';
      const A = 'Send A';
      const B = 'Send B';
      const C = 'Follow-up C';
      localStorage.setItem(key, JSON.stringify({ v: 2, text: OLD }));
      showSession(sid);

      const resolvers: Array<(ok: boolean) => void> = [];
      const controlledSend = () => new Promise<boolean>((resolve) => {
        resolvers.push(resolve);
      });

      render(<ChatInput onSend={controlledSend} />);

      typeText(A);
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      typeText(B);
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      typeText(C);
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual([C, B, A, OLD]);

      // A succeeds first while B is still pending and C is in the box
      await act(async () => {
        resolvers[0](true);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual([C, B, OLD]);

      // B then fails -> rollback restores B to box, preserving C and OLD, without resurrecting A
      await act(async () => {
        resolvers[1](false);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(editor().textContent).toBe(B);
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS + 100); });
      expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual([B, C, OLD]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([false, true])(
    'offline reload: manual resend (attachment dropped=%s) removes the restored draft, not the unhandled draft',
    async (dropped) => {
      const sid = `rt-offline-claim-${dropped}`;
      const key = composerDraftStorageKey(sid, false)!;
      const old = 'Keep this earlier note';
      const original = 'Send the book club announcement';
      const retryText = dropped ? original : `${original} on Saturday`;
      const attachment = makeImageAttachment('offline-retry', 'announcement.png');
      showSession(sid);
      localStorage.setItem(key, JSON.stringify({
        v: 2,
        text: original,
        ...(dropped ? { dropped: [attachment.name] } : { attachments: [attachment] }),
        older: [{ text: old }],
      }));
      writeOfflinePendingSend({
        composerKey: key,
        text: original,
        at: Date.now(),
        clientMessageId: 'offline-retry-message',
        hasAttachments: true,
      });
      try {
        const retry = vi.fn(onSend);
        render(<ChatInput onSend={retry} />);
        expect(editor().textContent).toContain(original);
        if (!dropped) expect(editor().textContent).toContain(attachment.name);
        expect(screen.getByTestId('offline-pending-send-notice').getAttribute('data-offline-send-state')).toBe('attachments_not_sent');
        if (!dropped) typeText(retryText);
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
        });
        expect(retry).toHaveBeenCalledWith(expect.objectContaining({ content: retryText }));
        expect(readComposerDraftEntries(key).map(({ text }) => text)).toEqual([old]);
        expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(old);
      } finally {
        clearOfflinePendingSend(key);
      }
    },
  );

  it('failed offline replay keeps even the live attachments that did not fit in draft storage', async () => {
    vi.useFakeTimers();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const sid = 'rt-offline-replay-rollback-budget';
    const key = composerDraftStorageKey(sid, false)!;
    const text = 'Send the posters';
    const older = 'Keep the earlier note';
    const small = makeImageAttachment('small-poster', 'small-poster.png');
    const large = makeImageAttachment('large-poster', 'large-poster.png', COMPOSER_DRAFT_ATTACHMENT_BUDGET_BYTES);
    const replay = Promise.withResolvers<boolean>();
    const send = vi.fn<() => Promise<boolean>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementationOnce(() => replay.promise)
      .mockResolvedValueOnce(true);
    const ref = React.createRef<ChatInputHandle>();
    const oldConnection = useServerConnectionStore.getState();
    localStorage.setItem(key, JSON.stringify({ v: 2, text: older }));
    showSession(sid);
    try {
      render(<ChatInput ref={ref} onSend={send} />);
      typeText(text);
      act(() => ref.current?.addAttachments([small, large]));
      const clickSend = () => fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      await act(async () => { clickSend(); });
      expect(send).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('offline-pending-send-notice').getAttribute('data-offline-send-state')).toBe('waiting');
      expect(readComposerDraftEntry(key)).toMatchObject({ text, attachments: [small], dropped: [large.name] });

      online.mockReturnValue(true);
      await act(async () => { useServerConnectionStore.getState().markEventStreamConnected(); });
      expect(send).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('offline-pending-send-notice').getAttribute('data-offline-send-state')).toBe('sending');
      expect(editor().textContent).toBe('');
      await act(async () => { replay.resolve(false); });
      expect(screen.getByTestId('offline-pending-send-notice').getAttribute('data-offline-send-state')).toBe('replay_failed');
      expect(editor().textContent).toContain(small.name);
      expect(editor().textContent).toContain(large.name);
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
      expect(readComposerDraftEntry(key)).toMatchObject({ text, attachments: [small], dropped: [large.name] });
      expect(readComposerDraftEntries(key).map((entry) => entry.text)).toEqual([text, older]);

      await act(async () => { clickSend(); });
      expect(send).toHaveBeenNthCalledWith(3, expect.objectContaining({ content: text, attachments: [small, large] }));
      expect(readComposerDraftEntries(key).map((entry) => entry.text)).toEqual([older]);
      expect(screen.getByTestId('unsent-draft-notice').textContent).toContain(older);
    } finally {
      clearOfflinePendingSend(key);
      online.mockRestore();
      useServerConnectionStore.setState(oldConnection);
      vi.useRealTimers();
    }
  });

  it('offline attachment recovery leaves the stored row unclaimed if the box already holds another file', async () => {
    vi.useFakeTimers();
    const sid = 'rt-offline-attachment-occupied';
    const key = composerDraftStorageKey(sid, false)!;
    const current = makeImageAttachment('current', 'current.png');
    const restored = makeImageAttachment('poster', 'poster.png');
    const text = 'Send the poster';
    const older = 'OLD note';
    localStorage.setItem(key, JSON.stringify({ v: 2, text, attachments: [restored], older: [{ text: older }] }));
    writeOfflinePendingSend({ composerKey: key, text, at: Date.now(), clientMessageId: 'offline-occupied', hasAttachments: true });
    try {
      const { result, unmount } = renderHook(() => {
        const [value, setValue] = useState('');
        const [attachments, setAttachments] = useState([current]);
        const replayRef = React.useRef(null);
        const input = { sessionId: sid, sessionless: false, value, setValue, attachments, setAttachments };
        const draft = useComposerDraftPersistence(input);
        useOfflinePendingSend({
          ...input,
          replayRef,
          onDiscardDraft: draft.discard,
          onClaimRestoredDraft: draft.claimRestoredDraft,
        });
        return { value, attachments };
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
      expect(result.current).toEqual({ value: '', attachments: [current] });
      expect(readComposerDraftEntries(key).map((entry) => [entry.text, entry.attachments.map(({ name }) => name)])).toEqual(
        [['', [current.name]], [text, [restored.name]], [older, []]],
      );
      unmount();
    } finally {
      clearOfflinePendingSend(key);
      vi.useRealTimers();
    }
  });

  it.each([
    ['switch', 'Send the poster'],
    ['switch', ''],
    ['settings', 'Send the poster'],
    ['settings', ''],
  ] as const)('offline attachment draft survives %s roundtrip (text=%j)', async (roundtrip, text) => {
    vi.useFakeTimers();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const sid = `rt-offline-attachment-${roundtrip}-${text ? 'text' : 'file'}`;
    const key = composerDraftStorageKey(sid, false)!;
    const poster = makeImageAttachment('poster', 'poster.png');
    const older = 'OLD note';
    const failedSend = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    localStorage.setItem(key, JSON.stringify({ v: 2, text, attachments: [poster], older: [{ text: older }] }));
    showSession(sid);
    try {
      let view = render(<ChatInput onSend={failedSend} />);
      fireEvent.click(within(screen.getAllByTestId('unsent-draft-notice')[0]).getByTestId('unsent-draft-put-back'));
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria })); });
      expect(failedSend).toHaveBeenCalledOnce();
      expect(screen.getByTestId('offline-pending-send-notice').getAttribute('data-offline-send-state')).toBe('waiting');
      expect(editor().textContent).toContain(poster.name);
      if (roundtrip === 'settings') {
        view.unmount();
        view = render(<ChatInput onSend={failedSend} />);
      } else {
        await act(async () => { showSession(`${sid}-other`); });
        expect(editor().textContent).not.toContain(poster.name);
        await act(async () => { showSession(sid); });
      }
      await act(async () => { await vi.advanceTimersByTimeAsync(600); });
      expect(readComposerDraftEntries(key).map((entry) => [entry.text, entry.attachments.map(({ name }) => name)])).toEqual(
        [[text, [poster.name]], [older, []]],
      );
      expect(editor().textContent).toContain(poster.name);
      if (text) expect(editor().textContent).toContain(text);
      view.unmount();
    } finally {
      clearOfflinePendingSend(key);
      online.mockRestore();
      vi.useRealTimers();
    }
  });

  it.each([false, true])('a send settling after Settings does not resurrect its draft (follow-up typed before settlement: %s)', async (earlyTyping) => {
    vi.useFakeTimers();
    try {
      const sid = `rt-remount-settlement-${earlyTyping}`;
      const key = composerDraftStorageKey(sid, false)!;
      const old = 'Earlier unhandled draft';
      const sent = 'Message that was sent';
      const followUp = 'Follow-up text to save';
      localStorage.setItem(key, JSON.stringify({ v: 2, text: old }));
      showSession(sid);
      const pending = Promise.withResolvers<boolean>();
      const first = render(<ChatInput onSend={() => pending.promise} />);
      typeText(sent);
      fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria }));
      expect(readComposerDraftEntries(key).map(({ text }) => text)).toEqual([sent, old]);
      first.unmount();
      render(<ChatInput onSend={onSend} />);
      if (earlyTyping) typeText(followUp);
      await act(async () => { pending.resolve(true); });
      if (!earlyTyping) typeText(followUp);
      await act(async () => { await vi.advanceTimersByTimeAsync(COMPOSER_DRAFT_DEBOUNCE_MS); });
      expect(readComposerDraftEntries(key).map(({ text }) => text)).toEqual([followUp, old]);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: zh.chatInput.sendAria })); });
      expect(readComposerDraftEntries(key).map(({ text }) => text)).toEqual([old]);
      const notice = screen.getByTestId('unsent-draft-notice');
      expect(notice.textContent).toContain(old);
      expect(notice.textContent).not.toContain(sent);
    } finally {
      vi.useRealTimers();
    }
  });

  it('I1 concurrent trackSend calls settle independently without leaking the earlier draft', async () => {
    const sid = 'rt-i1-tracksend';
    const key = composerDraftStorageKey(sid, false)!;
    const { result, rerender } = renderHook(
      ({ value }: { value: string }) => useComposerDraftPersistence({
        sessionId: sid,
        sessionless: false,
        value,
        setValue: () => undefined,
      }),
      { initialProps: { value: 'First tracked send' } },
    );

    let resolveA!: (ok: boolean) => void;
    let resolveB!: (ok: boolean) => void;
    const deferredA = new Promise<boolean>((r) => { resolveA = r; });
    const deferredB = new Promise<boolean>((r) => { resolveB = r; });
    let promiseA!: Promise<boolean | 'timeout'>;
    let promiseB!: Promise<boolean | 'timeout'>;

    act(() => {
      promiseA = result.current.trackSend(() => deferredA);
    });
    rerender({ value: '' });
    rerender({ value: 'Second tracked send' });
    act(() => {
      promiseB = result.current.trackSend(() => deferredB);
    });
    rerender({ value: '' });

    // B settles first while A is still pending
    await act(async () => {
      resolveB(true);
      await promiseB;
    });
    expect(result.current.notice).toBeNull();
    expect(readComposerDraftEntries(key).map((e) => e.text)).toEqual(['First tracked send']);

    // A settles second -> storage is completely cleared
    await act(async () => {
      resolveA(true);
      await promiseA;
    });
    expect(localStorage.getItem(key)).toBeNull();
    expect(result.current.notice).toBeNull();
  });
});
const KEY_COLD = composerDraftStorageKey('rt-cold', false)!;
