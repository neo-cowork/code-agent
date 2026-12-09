// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { executeLoadSessions } from '../../../src/renderer/stores/sessionListPagination';
import { useSessionStore, type CreateSessionOptions, type SessionWithMeta } from '../../../src/renderer/stores/sessionStore';
import { useSessionUIStore } from '../../../src/renderer/stores/sessionUIStore';

vi.mock('../../../src/renderer/stores/sessionStore', async () => {
  const { create } = await import('zustand');
  return {
    useSessionStore: create<{
      sessions: SessionWithMeta[];
      currentSessionId: string | null;
      switchSession: (id: string) => Promise<void>;
      createSession: (title?: string, options?: CreateSessionOptions) => Promise<SessionWithMeta | null>;
    }>((set) => ({
      sessions: [],
      currentSessionId: null,
      switchSession: vi.fn(async (id: string) => { set({ currentSessionId: id }); }),
      createSession: vi.fn(async (title?: string, options?: CreateSessionOptions) => {
        const draft = {
          ...session('draft', 0),
          projectId: options?.projectId,
          workingDirectory: options?.workingDirectory ?? undefined,
          title: title ?? '',
        };
        set((state) => ({
          sessions: [draft, ...state.sessions],
          currentSessionId: draft.id,
        }));
        return draft;
      }),
    })),
  };
});

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      language: 'en',
      syncActiveAgentForSession: vi.fn(),
      syncWorkbenchForSession: vi.fn(),
    }),
  },
}));

const projectId = 'reading-club';
const workingDirectory = '/projects/reading-club';
const pendingDeletesKey = 'neo.sessionPendingDeletes.v1';

function session(id: string, updatedAt: number, project = projectId): SessionWithMeta {
  return {
    id,
    title: id,
    modelConfig: { provider: 'openai', model: 'gpt-5' },
    projectId: project,
    workingDirectory,
    type: 'chat',
    createdAt: updatedAt,
    updatedAt,
    messageCount: 0,
    turnCount: 0,
  };
}

function expectLanding(id: string): void {
  const state = useSessionStore.getState();
  expect(state.currentSessionId).toBe(id);
  expect(state.sessions.find((row) => row.id === state.currentSessionId)?.projectId).toBe(projectId);
}

describe('sessionUIStore.softDelete project landing', () => {
  const otherProject = session('other-project', 5, 'holidays');
  const newest = session('newest', 4);
  const previous = session('previous', 3);
  const current = session('current', 2);
  const next = session('next', 1);
  const oldest = session('oldest', 0);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    useSessionUIStore.setState({ pendingDelete: null });
  });

  it.each([
    { deleted: current, expected: next },
    { deleted: oldest, expected: next },
  ])('lands on the next row or the nearest previous row ($deleted.id)', ({ deleted, expected }) => {
    useSessionStore.setState({
      sessions: [otherProject, oldest, newest, next, previous, current],
      currentSessionId: deleted.id,
    });

    useSessionUIStore.getState().softDelete([deleted.id]);

    expectLanding(expected.id);
    expect(useSessionStore.getState().createSession).not.toHaveBeenCalled();
  });

  it('opens a blank session in the same project when its last session is deleted', () => {
    const app = useAppStore.getState();
    const getAppState = vi.spyOn(useAppStore, 'getState').mockReturnValueOnce(app);
    useSessionStore.setState({ sessions: [otherProject, current], currentSessionId: current.id });

    useSessionUIStore.getState().softDelete([current.id]);
    getAppState.mockRestore();

    const state = useSessionStore.getState();
    expect(state.createSession).toHaveBeenCalledWith('New conversation', { workingDirectory, projectId });
    expect(state.switchSession).not.toHaveBeenCalled();
    expect(app.syncActiveAgentForSession).toHaveBeenCalledWith(null);
    expect(app.syncWorkbenchForSession).toHaveBeenCalledWith(null);
    expectLanding('draft');
  });

  it('skips every deleted ID and uses the open row as the anchor in a batch', () => {
    useSessionStore.setState({
      sessions: [otherProject, newest, previous, current, next, oldest],
      currentSessionId: current.id,
    });

    useSessionUIStore.getState().softDelete([newest.id, next.id, current.id]);

    expectLanding(oldest.id);
    expect(useSessionStore.getState().sessions.map((row) => row.id)).toEqual([otherProject.id, previous.id, oldest.id]);
  });

  it('hides the pending row and keeps the loaded tail on a replacement refresh', async () => {
    const older = Array.from({ length: 51 }, (_, index) => session(`older-${index}`, -index - 1, 'holidays'));
    const before = [otherProject, current, ...older];
    useSessionStore.setState({ sessions: before, currentSessionId: current.id });
    const draft = session('draft', 6);
    let finishReplacement!: (value: SessionWithMeta) => void;
    const creation = new Promise<SessionWithMeta>((resolve) => { finishReplacement = resolve; });
    vi.mocked(useSessionStore.getState().createSession).mockReturnValueOnce(creation);
    useSessionUIStore.getState().softDelete([current.id]);
    vi.stubGlobal('window', {
      domainAPI: {
        invoke: vi.fn(async (_domain: string, _action: string, { limit }: { limit: number }) => ({
          success: true,
          data: [draft, ...before].slice(0, limit),
        })),
      },
    });

    await executeLoadSessions({ get: useSessionStore.getState, set: useSessionStore.setState }, { silent: true });

    expect(useSessionStore.getState().sessions.map((row) => row.id)).toEqual([draft.id, otherProject.id, ...older.map((row) => row.id)]);
    useSessionStore.setState({ currentSessionId: draft.id });
    finishReplacement(draft);
    await useSessionUIStore.getState().pendingDelete?.replacement;
    expectLanding('draft');
  });

  it('restores the original batch when replacement creation fails after the timer expires', async () => {
    const app = useAppStore.getState();
    const getAppState = vi.spyOn(useAppStore, 'getState').mockReturnValue(app);
    let failReplacement!: (value: null) => void;
    const failure = new Promise<null>((resolve) => { failReplacement = resolve; });
    const invoke = vi.fn();
    vi.stubGlobal('window', { domainAPI: { invoke } });
    useSessionStore.setState({ sessions: [otherProject, previous, current], currentSessionId: current.id });
    vi.mocked(useSessionStore.getState().createSession).mockReturnValueOnce(failure);

    useSessionUIStore.getState().softDelete([previous.id, current.id]);
    await vi.advanceTimersByTimeAsync(5000);

    expect(useSessionStore.getState().sessions).toEqual([otherProject]);
    expect(invoke).not.toHaveBeenCalled();

    failReplacement(null);
    await useSessionUIStore.getState().pendingDelete?.replacement;
    expect(useSessionStore.getState().sessions).toEqual([otherProject, previous, current]);
    expect(useSessionStore.getState().switchSession).not.toHaveBeenCalled();
    expect(app.syncActiveAgentForSession).toHaveBeenLastCalledWith(current.id, { metadata: current.metadata });
    expect(app.syncWorkbenchForSession).toHaveBeenLastCalledWith(current.id);
    expect(useSessionUIStore.getState().pendingDelete).toBeNull();
    expect(localStorage.getItem(pendingDeletesKey)).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
    expectLanding(current.id);
    getAppState.mockRestore();
  });
});

describe('sidebar session deletion across page loads', () => {
  const first = session('weekly-report', 3);
  const second = session('meeting-notes', 2);
  const third = session('customer-summary', 1);
  let hostSessions: SessionWithMeta[];
  let page: Awaited<ReturnType<typeof startPage>>;
  let invoke: ReturnType<typeof mockHost>;

  function mockHost() {
    return vi.fn(async (_domain: string, action: string, payload?: { sessionId?: string }) => {
      if (action === 'delete') {
        hostSessions = hostSessions.filter(({ id }) => id !== payload?.sessionId);
      }
      return { success: true, data: action === 'list' ? hostSessions : null };
    });
  }

  async function startPage() {
    vi.resetModules();
    const { useSessionStore: store } = await import('../../../src/renderer/stores/sessionStore');
    const { useSessionUIStore: ui } = await import('../../../src/renderer/stores/sessionUIStore');
    const { executeLoadSessions: load } = await import('../../../src/renderer/stores/sessionListPagination');
    const loadSessions = () => load({ get: store.getState, set: store.setState });
    store.setState({ sessions: [], currentSessionId: null, loadSessions });
    await loadSessions();
    return { ui, store, loadSessions };
  }

  async function reloadPage() {
    window.dispatchEvent(new Event('pagehide'));
    vi.clearAllTimers();
    // The old page's actions and timers are discarded. The browser keeps localStorage.
    page = await startPage();
  }

  function deletedIds() {
    return invoke.mock.calls.filter(([, action]) => action === 'delete').map(([, , payload]) => payload?.sessionId);
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    hostSessions = [first, second, third];
    invoke = mockHost();
    vi.stubGlobal('domainAPI', { invoke });
    page = await startPage();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('replays an un-undone delete before loading the first list', async () => {
    page.ui.getState().softDelete([first.id]);
    expect(deletedIds()).toEqual([]);

    invoke.mockClear();
    await reloadPage();

    expect(invoke.mock.calls.map(([, action]) => action)).toEqual(['delete', 'list']);
    expect(deletedIds()).toEqual([first.id]);
    expect(page.store.getState().sessions.map(({ id }) => id)).toEqual([second.id, third.id]);
    expect(localStorage.getItem(pendingDeletesKey)).toBeNull();
  });

  it('keeps an undone delete after a same-page refresh and a page reload', async () => {
    page.ui.getState().softDelete([first.id]);
    await page.loadSessions();
    expect(page.store.getState().sessions.map(({ id }) => id)).toEqual([second.id, third.id]);
    expect(deletedIds()).toEqual([]);
    page.ui.getState().undoDelete();
    await page.loadSessions();
    expect(page.store.getState().sessions.map(({ id }) => id)).toContain(first.id);

    await reloadPage();

    expect(deletedIds()).toEqual([]);
    expect(page.store.getState().sessions.map(({ id }) => id)).toContain(first.id);
  });

  it('loads the existing replacement after reloading a deleted open project session', async () => {
    hostSessions = [first];
    await page.loadSessions();
    page.store.setState({ currentSessionId: first.id });
    page.ui.getState().softDelete([first.id]);
    await page.ui.getState().pendingDelete?.replacement;
    const replacement = page.store.getState().sessions[0];
    expect(replacement).toMatchObject({ id: 'draft', projectId, title: 'New conversation' });
    expect(page.store.getState().createSession).toHaveBeenCalledTimes(1);
    hostSessions.push(replacement);

    await reloadPage();

    expect(deletedIds()).toEqual([first.id]);
    expect(page.store.getState().createSession).toHaveBeenCalledTimes(1);
    expect(page.store.getState().sessions.map(({ id }) => id)).toEqual([replacement.id]);
  });

  it('replays all three deletes if the two earlier batches were interrupted by reload', async () => {
    const interrupted = new Promise<{ success: boolean; data: null }>(() => {});
    page.ui.getState().softDelete([first.id]);
    invoke.mockReturnValueOnce(interrupted);
    page.ui.getState().softDelete([second.id]);
    invoke.mockReturnValueOnce(interrupted);
    page.ui.getState().softDelete([third.id]);
    expect(deletedIds()).toEqual([first.id, second.id]);

    invoke.mockClear();
    await reloadPage();

    expect(deletedIds()).toEqual([first.id, second.id, third.id]);
    expect(page.store.getState().sessions).toEqual([]);
    expect(localStorage.getItem(pendingDeletesKey)).toBeNull();
  });

  it('keeps failed deletes visible and retries them once per page', async () => {
    page.ui.getState().softDelete([first.id, second.id]);
    invoke.mockResolvedValueOnce({ success: false, data: null });
    await vi.advanceTimersByTimeAsync(5000);
    expect(deletedIds()).toEqual([first.id, second.id]);
    expect(localStorage.getItem(pendingDeletesKey)).toBe(JSON.stringify([first.id]));

    await page.loadSessions();
    expect(deletedIds()).toEqual([first.id, second.id]);
    expect(page.store.getState().sessions.map(({ id }) => id)).toEqual([first.id, third.id]);

    invoke.mockClear();
    invoke.mockResolvedValueOnce({ success: false, data: null });
    await reloadPage();
    expect(deletedIds()).toEqual([first.id]);
    expect(page.store.getState().sessions.map(({ id }) => id)).toEqual([first.id, third.id]);
    expect(localStorage.getItem(pendingDeletesKey)).toBe(JSON.stringify([first.id]));
    await page.loadSessions();
    expect(deletedIds()).toEqual([first.id]);

    invoke.mockClear();
    await reloadPage();
    expect(deletedIds()).toEqual([first.id]);
    expect(page.store.getState().sessions.map(({ id }) => id)).toEqual([third.id]);
    expect(localStorage.getItem(pendingDeletesKey)).toBeNull();
  });
});
