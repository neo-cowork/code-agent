// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, type NotificationShowEvent } from '../../../src/shared/ipc';
import { NEEDS_INPUT_NATIVE_FALLBACK } from '../../../src/shared/constants';
import { permissionNotice } from '../../../src/shared/utils/toolUserLabel';
import { cronCenterEn } from '../../../src/renderer/i18n/cronCenter';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useWorkbenchFocusStore } from '../../../src/renderer/stores/workbenchFocusStore';
import { useToastStore } from '../../../src/renderer/hooks/useToast';

// Real hook, real postOsNotification/retractOsNotification (spied pass-through), real stores and
// click routing. Only the shell invoke/listen and host IPC transport boundaries are faked.
vi.mock('../../../src/renderer/utils/osNotification', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/renderer/utils/osNotification')>();
  return {
    ...actual,
    postOsNotification: vi.fn(actual.postOsNotification),
    retractOsNotification: vi.fn(actual.retractOsNotification),
  };
});

import { useCronOsNotification } from '../../../src/renderer/hooks/useCronOsNotification';
import { postOsNotification, retractOsNotification } from '../../../src/renderer/utils/osNotification';

const callbacks = new Map<number, (event: unknown) => void>();
let show: ((event: NotificationShowEvent) => void) | undefined;
let agentEvent: ((event: { type?: string; sessionId?: string; streamEpoch?: string; seq?: number; data?: unknown }) => void) | undefined;
let permissionSync: ((payload: { sessionId?: string; request?: { id?: string; requestId?: string; resolved?: boolean } }) => void) | undefined;
type NativeInvokeResult = { backend: string; ok: boolean; reason?: string } | number | boolean | void;
const invoke = vi.fn(async (command: string, args?: Record<string, unknown>, _options?: unknown): Promise<NativeInvokeResult> => {
  if (command === 'post_system_notification' || command === 'retract_system_notification') return { backend: 'unc', ok: true };
  if (command === 'plugin:event|listen') return 1;
  if (command === 'plugin:event|unlisten' || command === 'plugin:notification|register_listener'
    || command === 'plugin:notification|remove_listener') return;
  throw new Error(`Unexpected native invoke: ${command} ${JSON.stringify(args)}`);
});
const domainInvoke = vi.fn(async (_domain: string, action: string, _payload?: unknown) => {
  if (action === 'listParkedApprovals') return { success: true, data: [] };
  if (action === 'reportClientDelivery') return { success: true, data: null };
  throw new Error(`Unexpected domain action: ${action}`);
});

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  callbacks.clear();
  show = undefined;
  agentEvent = undefined;
  permissionSync = undefined;
  useToastStore.setState({ toasts: [] });
  vi.clearAllMocks();
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      invoke,
      metadata: { currentWindow: { label: 'main' } },
      transformCallback: (callback: (event: unknown) => void) => {
        const id = callbacks.size + 1;
        callbacks.set(id, callback);
        return id;
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: vi.fn() },
    codeAgentAPI: {
      on: (channel: string, callback: (event: never) => void) => {
        if (channel === IPC_CHANNELS.NOTIFICATION_SHOW) show = callback as (event: NotificationShowEvent) => void;
        if (channel === 'agent:event') agentEvent = callback as typeof agentEvent;
        if (channel === IPC_CHANNELS.PERMISSION_SYNC) permissionSync = callback as typeof permissionSync;
        return () => {};
      },
    },
    domainAPI: { invoke: domainInvoke },
  });
  useAppStore.setState({
    language: 'en', showSettings: false, showCronCenter: false, showCapabilityHub: false,
    cronCenterRunsRequested: false,
    queuedPermissionRequests: {}, pendingPermissionRequest: null, pendingPermissionSessionId: null,
  });
  // The user asked in "Friday review" and then switched to another app.
  useSessionStore.setState({ currentSessionId: 'S1', sessions: [] });
  useWorkbenchFocusStore.setState({ workbenchFocused: false });
  vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const key of ['__TAURI_INTERNALS__', '__TAURI_EVENT_PLUGIN_INTERNALS__', 'codeAgentAPI', 'domainAPI']) {
    Reflect.deleteProperty(window, key);
  }
});

async function mount() {
  const onOpenSession = vi.fn();
  renderHook(() => useCronOsNotification(cronCenterEn.cronCenter, onOpenSession));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith('plugin:event|listen',
    expect.objectContaining({ event: 'notification-clicked' }), undefined));
  return onOpenSession;
}

/** Same shape as notificationService.notifyNeedsInput → enqueueBudgeted → deliver broadcasts. */
function needsInput(id: string, sessionId: string, tool: string, taskName = 'Friday review'): NotificationShowEvent {
  return {
    id,
    ...permissionNotice(tool, 'en', 'approval', taskName),
    sessionId,
    urgent: true,
    markSessionUnread: true,
    dedupeKey: `approval-${id}`,
    tool,
  };
}

const retractEvent = (dedupeKey: string): NotificationShowEvent => ({
  id: `retract-${dedupeKey}`, title: '', body: '', sessionId: '', dedupeKey, retract: true,
});

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function emit(event: NotificationShowEvent, gapMs = 10) {
  act(() => show!(event));
  await advance(gapMs);
}

async function click(id: string) {
  const registration = invoke.mock.calls.find(([command]) => command === 'plugin:event|listen')!;
  const callbackId = registration[1]!.handler as number;
  await act(async () => { callbacks.get(callbackId)!({ payload: { id } }); });
}

const posted = () => vi.mocked(postOsNotification).mock.calls;
const nativePosts = () => invoke.mock.calls.filter(([command]) => command === 'post_system_notification');
const nativeRetracts = () => invoke.mock.calls.filter(([command]) => command === 'retract_system_notification');

describe('needs-input banner fold on the renderer delivery path', () => {
  it('folds 4 approvals from one session within 3 s into one banner that opens that session', async () => {
    const onOpenSession = await mount();
    const events = [
      needsInput('n1', 'S2', 'Write'),
      needsInput('n2', 'S2', 'Edit'),
      needsInput('n3', 'S2', 'Bash'),
      needsInput('n4', 'S2', 'Write'),
    ];
    for (const event of events) await emit(event);
    expect(posted()).toHaveLength(0);

    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(posted()).toHaveLength(1);
    const [notice, flags] = posted()[0];
    expect(notice).toEqual({
      title: '4 approvals needed',
      body: 'Needs your approval: Write file, Edit file, Run command and 1 more',
    });
    expect(flags).toMatchObject({ id: 'n1', urgent: true, failure: false, viewingSession: false });
    await waitFor(() => expect(nativePosts()).toEqual([
      ['post_system_notification', { title: '4 approvals needed', body: notice.body, id: 'n1', sessionId: 'S2' }],
    ]));

    await click('n1');
    await waitFor(() => expect(onOpenSession.mock.calls).toEqual([['S2']]));

    // Per-item bookkeeping is unchanged: coming back still counts all four.
    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(['4 alerts need you']);
  });

  it('counts repeated actions in Chinese after a buffered withdrawal', async () => {
    await mount();
    useAppStore.setState({ language: 'zh' });
    for (const id of ['a', 'b', 'c', 'd', 'e']) await emit(needsInput(id, 'S2', 'Write'));
    await emit(retractEvent('approval-c'));
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    await waitFor(() => expect(nativePosts()).toEqual([
      ['post_system_notification', {
        title: '4 项操作等你确认', body: '等你确认：写入文件，还有 3 项', id: 'a', sessionId: 'S2',
      }],
    ]));
  });

  it('posts a single approval unchanged once the window ends', async () => {
    await mount();
    const event = needsInput('solo', 'S2', 'Write');
    await emit(event);
    expect(posted()).toHaveLength(0);
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(posted()).toHaveLength(1);
    expect(posted()[0][0]).toEqual({ title: event.title, body: event.body });
    expect(posted()[0][1]).toMatchObject({ id: 'solo', urgent: true });
  });

  it('keeps sessions apart: two sessions give two banners', async () => {
    await mount();
    const a1 = needsInput('a1', 'S2', 'Write');
    const b1 = needsInput('b1', 'S3', 'Bash', 'Budget sheet');
    await emit(a1);
    await emit(b1);
    await emit(needsInput('a2', 'S2', 'Edit'));
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(posted().map(([notice, flags]) => [flags?.id, notice])).toEqual([
      ['a1', { title: '2 approvals needed', body: 'Needs your approval: Write file, Edit file' }],
      ['b1', { title: b1.title, body: b1.body }],
    ]);
  });

  it('drops buffered approvals retracted before the window ends: zero banners', async () => {
    await mount();
    const events = ['r1', 'r2', 'r3'].map((id) => needsInput(id, 'S2', 'Write'));
    for (const event of events) await emit(event);
    for (const event of events) await emit(retractEvent(event.dedupeKey!));
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(posted()).toHaveLength(0);
    expect(nativePosts()).toHaveLength(0);
    expect(retractOsNotification).not.toHaveBeenCalled();
    expect(domainInvoke).toHaveBeenCalledWith(expect.anything(), 'reportClientDelivery', expect.objectContaining({
      reason: 'retract', dedupeKey: 'approval-r1', retractFolded: true,
    }));
  });

  it('retracts a delivered folded banner only after all its keys are retracted', async () => {
    await mount();
    const [first, second] = ['f1', 'f2'].map((id) => needsInput(id, 'S2', 'Write'));
    await emit(first);
    await emit(second);
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(posted()).toHaveLength(1);

    await emit(retractEvent(first.dedupeKey!));
    expect(retractOsNotification).not.toHaveBeenCalled();
    await emit(retractEvent(second.dedupeKey!));
    expect(vi.mocked(retractOsNotification).mock.calls).toEqual([['f1']]);
    await waitFor(() => expect(nativeRetracts()).toEqual([['retract_system_notification', { id: 'f1' }]]));
  });

  it.each(['click', 'retract'] as const)('can %s an active fold after its first event leaves recent history', async (action) => {
    const onOpenSession = await mount();
    const first = needsInput('old-first', 'S2', 'Write');
    const second = needsInput('old-second', 'S2', 'Edit');
    await emit(first);
    await emit(second);
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(nativePosts()).toHaveLength(1);

    for (let i = 0; i < 49; i++) {
      act(() => show!({ id: `recent-${i}`, title: 'Done', body: '', sessionId: 'S3' }));
    }
    if (action === 'click') {
      await click(first.id);
      expect(onOpenSession).toHaveBeenCalledExactlyOnceWith('S2');
      return;
    }

    await emit(retractEvent(first.dedupeKey!));
    expect(retractOsNotification).not.toHaveBeenCalled();
    await emit(retractEvent(second.dedupeKey!));
    expect(nativeRetracts()).toEqual([['retract_system_notification', { id: first.id }]]);
    await emit(retractEvent(second.dedupeKey!));
    expect(retractOsNotification).toHaveBeenCalledExactlyOnceWith(first.id);
  });

  it('keeps the oldest fold retractable with more than 50 outstanding folded banners', async () => {
    await mount();
    for (let i = 0; i < 51; i++) {
      act(() => {
        show!(needsInput(`first-${i}`, `fold-${i}`, 'Write'));
        show!(needsInput(`second-${i}`, `fold-${i}`, 'Edit'));
      });
    }
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(nativePosts()).toHaveLength(51);

    await emit(retractEvent('approval-second-0'));
    expect(retractOsNotification).not.toHaveBeenCalled();
    await emit(retractEvent('approval-first-0'));
    expect(nativeRetracts()).toEqual([['retract_system_notification', { id: 'first-0' }]]);
  });

  it('leaves keyless urgent notices out of the fold: posted at once, approvals keep their copy and retract', async () => {
    await mount();
    const approval = needsInput('k1', 'S2', 'Write');
    // notifyNeedsInput without dedupeKey/tool (design autonomy, canvas ops, confirm/ask prompts).
    const keyless: NotificationShowEvent = {
      id: 'canvas-1', title: 'Canvas changes need confirmation', body: '2 canvas changes', sessionId: 'S2',
      urgent: true, markSessionUnread: true,
    };
    await emit(approval);
    await emit(keyless);
    expect(posted().map(([notice, flags]) => [flags?.id, notice])).toEqual([
      ['canvas-1', { title: keyless.title, body: keyless.body }],
    ]);

    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(posted().map(([notice, flags]) => [flags?.id, notice])).toEqual([
      ['canvas-1', { title: keyless.title, body: keyless.body }],
      ['k1', { title: approval.title, body: approval.body }],
    ]);

    await emit(retractEvent(approval.dedupeKey!));
    expect(vi.mocked(retractOsNotification).mock.calls).toEqual([['k1']]);
  });

  it('Policy A + B combined: updates OS banner 4→3→2→1→0 with same ID, repushes on background after click, and shows in-app summary only once', async () => {
    const onOpenSession = await mount();
    const events = [
      needsInput('p1', 'S2', 'Write'),
      needsInput('p2', 'S2', 'Edit'),
      needsInput('p3', 'S2', 'Bash'),
      needsInput('p4', 'S2', 'Write'),
    ];
    for (const event of events) await emit(event);
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);

    await waitFor(() => expect(nativePosts()).toHaveLength(1));
    expect(nativePosts()[0][1]).toMatchObject({ id: 'p1', title: '4 approvals needed' });

    await click('p1');
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith('S2'));

    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(['4 alerts need you']);

    await advance(3_000);
    expect(useToastStore.getState().toasts).toHaveLength(0);

    useSessionStore.setState({ currentSessionId: 'S2' });
    await emit(retractEvent('approval-p1'));
    expect(nativePosts()).toHaveLength(1);

    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('blur')); });
    await waitFor(() => expect(nativePosts()).toHaveLength(2));
    expect(nativePosts()[1][1]).toMatchObject({ id: 'p1', title: '3 approvals needed' });

    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(useToastStore.getState().toasts).toHaveLength(0);

    await click('p1');
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledTimes(2));

    vi.mocked(document.hasFocus).mockReturnValue(false);
    useSessionStore.setState({ currentSessionId: 'S1' });
    await emit(retractEvent('approval-p2'));
    await waitFor(() => expect(nativePosts().at(-1)?.[1]).toMatchObject({ id: 'p1', title: '2 approvals needed' }));

    await emit(retractEvent('approval-p3'));
    await waitFor(() => expect(nativePosts().at(-1)?.[1]).toMatchObject({ id: 'p1', title: events[3].title }));

    await emit(retractEvent('approval-p4'));
    await waitFor(() => expect(nativeRetracts()).toEqual([['retract_system_notification', { id: 'p1' }]]));
  });

  it('P1-1: PERMISSION_SYNC resolving a single requestId decrements 4→3→2→1→0 instead of wiping the whole session', async () => {
    await mount();
    const events = [
      needsInput('ps1', 'S2', 'Write'),
      needsInput('ps2', 'S2', 'Edit'),
      needsInput('ps3', 'S2', 'Bash'),
      needsInput('ps4', 'S2', 'Write'),
    ];
    for (const event of events) await emit(event);
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    await waitFor(() => expect(nativePosts()).toHaveLength(1));
    expect(nativePosts()[0][1]).toMatchObject({ id: 'ps1', title: '4 approvals needed' });

    // Resolving #1 via PERMISSION_SYNC must decrement 4→3 (NOT retract to 0, and Policy B still keeps 3!)
    act(() => {
      permissionSync!({ sessionId: 'S2', request: { id: 'approval-ps1', resolved: true } });
    });
    await waitFor(() => expect(nativePosts()).toHaveLength(2));
    expect(nativePosts()[1][1]).toMatchObject({ id: 'ps1', title: '3 approvals needed' });
    expect(nativeRetracts()).toHaveLength(0);

    // Resolving #2 via agent:event permission_request decrements 3→2
    act(() => {
      agentEvent!({ type: 'permission_request', sessionId: 'S2', streamEpoch: 'test-epoch', seq: 1, data: { id: 'approval-ps2', resolved: true } });
    });
    await waitFor(() => expect(nativePosts()).toHaveLength(3));
    expect(nativePosts()[2][1]).toMatchObject({ id: 'ps1', title: '2 approvals needed' });

    // Returning to foreground still summarizes the 2 remaining unseen alerts (Policy B)
    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(useToastStore.getState().toasts.map((t) => t.message)).toEqual(['2 alerts need you']);

    // Resolving #3 (2→1) and #4 (1→0 retract)
    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => {
      permissionSync!({ sessionId: 'S2', request: { id: 'approval-ps3', resolved: true } });
    });
    await waitFor(() => expect(nativePosts()).toHaveLength(4));
    expect(nativePosts()[3][1]).toMatchObject({ id: 'ps1', title: events[3].title });

    act(() => {
      permissionSync!({ sessionId: 'S2', request: { id: 'approval-ps4', resolved: true } });
    });
    await waitFor(() => expect(nativeRetracts()).toEqual([['retract_system_notification', { id: 'ps1' }]]));
  });

  it('P1-2 & P2-3: counts 5th item arriving while viewing session, repushes suppressed initial delivery on blur, and never double-routes before repush', async () => {
    const onOpenSession = await mount();
    // Case A: 4 arrive while away -> user clicks -> views S2 -> 5th arrives while viewing S2 -> blur repushes 5!
    for (const id of ['f1', 'f2', 'f3', 'f4']) await emit(needsInput(id, 'S2', 'Write'));
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    await waitFor(() => expect(nativePosts()).toHaveLength(1));

    await click('f1');
    expect(onOpenSession).toHaveBeenCalledTimes(1);
    // Duplicate click before any repush must remain deduplicated (P2-3)
    await click('f1');
    expect(onOpenSession).toHaveBeenCalledTimes(1);

    vi.mocked(document.hasFocus).mockReturnValue(true);
    useSessionStore.setState({ currentSessionId: 'S2' });
    await emit(needsInput('f5', 'S2', 'Bash'));
    // Still viewing S2: no popup banner yet, and duplicate click still deduplicated
    expect(nativePosts()).toHaveLength(1);
    await click('f1');
    expect(onOpenSession).toHaveBeenCalledTimes(1);

    // Switch to background -> repushes ALL 5 with same id='f1'
    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('blur')); });
    await waitFor(() => expect(nativePosts()).toHaveLength(2));
    expect(nativePosts()[1][1]).toMatchObject({ id: 'f1', title: '5 approvals needed' });

    // Case B: item arrives in S3 while away, user focuses & views S3 BEFORE fold timer fires (suppressed-viewing),
    // then blurs -> must still push on blur!
    await emit(needsInput('s3-1', 'S3', 'Edit'));
    vi.mocked(document.hasFocus).mockReturnValue(true);
    useSessionStore.setState({ currentSessionId: 'S3' });
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    // Initial delivery was suppressed-viewing -> still only 2 native posts
    expect(nativePosts()).toHaveLength(2);

    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('blur')); });
    await waitFor(() => expect(nativePosts()).toHaveLength(3));
    expect(nativePosts()[2][1]).toMatchObject({ id: 's3-1', sessionId: 'S3' });
  });

  it('keeps both buffered and delivered approvals through recoverable errors', async () => {
    await mount();
    await emit(needsInput('recover', 'S2', 'Write'));
    const recoverable = { type: 'error', sessionId: 'S2', streamEpoch: 'test-epoch', data: { terminal: false } };
    act(() => agentEvent!({ ...recoverable, seq: 1 }));
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    expect(nativePosts()).toHaveLength(1);
    act(() => agentEvent!({ ...recoverable, seq: 2 }));
    expect(nativeRetracts()).toHaveLength(0);
    await emit(needsInput('second', 'S2', 'Edit'));
    expect(nativePosts().at(-1)?.[1]).toMatchObject({ id: 'recover', title: '2 approvals needed' });
    act(() => agentEvent!({ ...recoverable, seq: 3, data: { terminal: true } }));
    await advance(1);
    expect(nativeRetracts()).toEqual([['retract_system_notification', { id: 'recover' }]]);
  });

  it.each(['buffered', 'delivered'])('agent_complete keeps the %s background approval on the same session', async (phase) => {
    await mount();
    const fg = needsInput('fg', 'S2', 'Write');
    const bg = needsInput('bg', 'S2', 'Bash');
    const request = { id: bg.dedupeKey!, type: 'command' as const, tool: 'Bash', details: {}, timestamp: Date.now(), runId: 'child' };
    if (phase === 'buffered') useAppStore.getState().enqueuePermissionRequest('S2', request);
    else useAppStore.getState().setPendingPermissionRequest(request, 'S2');
    await emit(fg);
    await emit(bg);
    if (phase === 'delivered') {
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      expect(nativePosts()[0][1]).toMatchObject({ id: fg.id, title: '2 approvals needed' });
    }
    act(() => agentEvent!({ type: 'agent_complete', sessionId: 'S2', streamEpoch: 'test-epoch', seq: 1 }));
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    const bannerId = phase === 'delivered' ? fg.id : bg.id;
    expect(nativePosts()).toHaveLength(phase === 'delivered' ? 2 : 1);
    expect(nativePosts().at(-1)?.[1]).toMatchObject({ id: bannerId, title: bg.title, body: bg.body });
    expect(nativeRetracts()).toHaveLength(0);

    vi.mocked(document.hasFocus).mockReturnValue(true);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0].message).toContain(bg.body);
    await emit(retractEvent(bg.dedupeKey!));
    expect(nativeRetracts()).toEqual([['retract_system_notification', { id: bannerId }]]);
  });

  it('sends just one legacy plugin banner through 4→3→2→1→0 and repeated background sync', async () => {
    await mount();
    const plugin = vi.fn();
    vi.stubGlobal('Notification', class { constructor(title: string) { plugin(title); } });
    try {
      for (const id of ['l1', 'l2', 'l3', 'l4']) await emit(needsInput(id, 'S2', 'Write'));
      invoke.mockResolvedValueOnce({ backend: 'legacy-needed', ok: false });
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      expect(plugin.mock.calls).toEqual([['4 approvals needed']]);
      for (const id of ['l1', 'l2', 'l3', 'l4']) {
        await emit(retractEvent('approval-' + id));
        act(() => { window.dispatchEvent(new Event('blur')); });
      }
      expect(nativePosts()).toHaveLength(1);
      expect(plugin).toHaveBeenCalledTimes(1);
      expect(nativeRetracts()).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('P2-4: agent_complete cancels a pending fold timer so no ghost banner fires later', async () => {
    await mount();
    await emit(needsInput('ghost-1', 'S9', 'Write'));
    act(() => {
      agentEvent!({ type: 'agent_complete', sessionId: 'S9', streamEpoch: 'test-epoch', seq: 1 });
    });
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS + 100);
    expect(nativePosts()).toHaveLength(0);
  });

  it('R3-1: trailing NOTIFICATION_SHOW retract for req-1 after PERMISSION_SYNC does NOT retract the active 3-remaining merged banner', async () => {
    await mount();
    const events = [
      needsInput('req-1', 'S2', 'Write'),
      needsInput('req-2', 'S2', 'Edit'),
      needsInput('req-3', 'S2', 'Bash'),
      needsInput('req-4', 'S2', 'Write'),
    ];
    for (const event of events) await emit(event);
    await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
    await waitFor(() => expect(nativePosts()).toHaveLength(1));
    expect(nativePosts()[0][1]).toMatchObject({ id: 'req-1', title: '4 approvals needed' });

    // 1) PERMISSION_SYNC settles req-1 first (4 -> 3 on same bannerId 'req-1')
    act(() => {
      permissionSync!({ sessionId: 'S2', request: { id: 'approval-req-1', resolved: true } });
    });
    await waitFor(() => expect(nativePosts()).toHaveLength(2));
    expect(nativePosts()[1][1]).toMatchObject({ id: 'req-1', title: '3 approvals needed' });
    expect(nativeRetracts()).toHaveLength(0);

    // 2) Trailing NOTIFICATION_SHOW { retract: true, dedupeKey: 'approval-req-1' } arrives right after:
    //    MUST NOT fall through to recentEventsRef and retract active bannerId 'req-1'!
    await emit(retractEvent('approval-req-1'));
    expect(nativeRetracts()).toHaveLength(0);

    // 3) Clicking banner then blurring still repushes the 3 remaining approvals under same id 'req-1'
    await click('req-1');
    vi.mocked(document.hasFocus).mockReturnValue(false);
    act(() => { window.dispatchEvent(new Event('blur')); });
    await waitFor(() => expect(nativePosts()).toHaveLength(3));
    expect(nativePosts()[2][1]).toMatchObject({ id: 'req-1', title: '3 approvals needed' });
    expect(nativeRetracts()).toHaveLength(0);
  });

  it('R3-2: when native post fails, keeps click dedupe locked and retries repush on next blur', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const onOpenSession = await mount();
      for (const id of ['err-1', 'err-2']) await emit(needsInput(id, 'S2', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      await waitFor(() => expect(nativePosts()).toHaveLength(1));

      // Click banner once -> handled
      await click('err-1');
      expect(onOpenSession).toHaveBeenCalledTimes(1);

      // Next native post fails (UNC error) on blur repush
      invoke.mockImplementationOnce(async (command: string) => {
        if (command === 'post_system_notification') {
          return { backend: 'unc', ok: false, reason: 'UNUserNotificationCenter transient error' };
        }
        return { backend: 'unc', ok: true };
      });
      vi.mocked(document.hasFocus).mockReturnValue(false);
      act(() => { window.dispatchEvent(new Event('blur')); });
      await waitFor(() => expect(nativePosts()).toHaveLength(2));

      // Failed post MUST NOT release the old click dedupe lock
      await click('err-1');
      expect(onOpenSession).toHaveBeenCalledTimes(1);

      // Subsequent blur retries repush cleanly; once it succeeds, click works again
      act(() => { window.dispatchEvent(new Event('blur')); });
      await waitFor(() => expect(nativePosts()).toHaveLength(3));
      expect(nativePosts()[2][1]).toMatchObject({ id: 'err-1', title: '2 approvals needed' });

      await click('err-1');
      await waitFor(() => expect(onOpenSession).toHaveBeenCalledTimes(2));
    } finally {
      warn.mockRestore();
    }
  });

  it('R4-1: coalesces back-to-back blur + visibilitychange(hidden) while repush is in-flight, routes clicks, and still retries after failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const onOpenSession = await mount();
      for (const id of ['coal-1', 'coal-2']) await emit(needsInput(id, 'S2', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      await waitFor(() => expect(nativePosts()).toHaveLength(1));

      // First click opens session and marks banner cleared by macOS
      await click('coal-1');
      expect(onOpenSession).toHaveBeenCalledTimes(1);

      // Hold the repush invoke promise open while BOTH blur AND visibilitychange(hidden) fire back-to-back
      let resolveRepush!: (res: { backend: string; ok: boolean; reason?: string }) => void;
      invoke.mockImplementationOnce(async (command: string) => {
        if (command === 'post_system_notification') {
          return await new Promise<{ backend: string; ok: boolean; reason?: string }>((resolve) => {
            resolveRepush = resolve;
          });
        }
        return { backend: 'unc', ok: true };
      });

      vi.mocked(document.hasFocus).mockReturnValue(false);
      Object.defineProperty(document, 'hidden', { value: true, configurable: true });
      act(() => {
        window.dispatchEvent(new Event('blur'));
        document.dispatchEvent(new Event('visibilitychange'));
      });

      // Exactly ONE native repush in-flight (no duplicate post, no stale deliverySeq invalidation)
      await waitFor(() => expect(nativePosts()).toHaveLength(2));
      expect(nativePosts()[1][1]).toMatchObject({ id: 'coal-1', title: '2 approvals needed' });

      // Settle the single in-flight repush as dispatched -> click dedupe released -> click routes cleanly
      await act(async () => {
        resolveRepush({ backend: 'unc', ok: true });
        await Promise.resolve();
      });
      expect(nativePosts()).toHaveLength(2);
      await click('coal-1');
      await waitFor(() => expect(onOpenSession).toHaveBeenCalledTimes(2));

      // Now simulate a failing in-flight repush with blur + visibilitychange firing together:
      // still only 1 failed attempt while in-flight, then next blur retries cleanly once failure settles
      let resolveFailedRepush!: (res: { backend: string; ok: boolean; reason?: string }) => void;
      invoke.mockImplementationOnce(async (command: string) => {
        if (command === 'post_system_notification') {
          return await new Promise<{ backend: string; ok: boolean; reason?: string }>((resolve) => {
            resolveFailedRepush = resolve;
          });
        }
        return { backend: 'unc', ok: true };
      });

      act(() => {
        window.dispatchEvent(new Event('blur'));
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await waitFor(() => expect(nativePosts()).toHaveLength(3));

      await act(async () => {
        resolveFailedRepush({ backend: 'unc', ok: false, reason: 'transient UNC failure' });
        await Promise.resolve();
      });
      expect(nativePosts()).toHaveLength(3);

      // Next blur retries and succeeds
      act(() => {
        window.dispatchEvent(new Event('blur'));
      });
      await waitFor(() => expect(nativePosts()).toHaveLength(4));
      await click('coal-1');
      await waitFor(() => expect(onOpenSession).toHaveBeenCalledTimes(3));
    } finally {
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
      warn.mockRestore();
    }
  });

  it('FU1-RED2: macOS WKWebView stale DOM focus (native is_focused=false) still folds 4 parallel approvals, posts merged banner, updates 4→3, and routes click', async () => {
    const platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    let nativeFocused = false;
    const origImpl = invoke.getMockImplementation();
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>, options?: unknown) => {
      if (command === 'plugin:window|is_focused') return nativeFocused;
      return origImpl!(command, args, options);
    });
    try {
      const onOpenSession = await mount();
      // User is on session S2, switched to Finder: WKWebView reports stale document.hasFocus()=true,
      // while native macOS window focus is false.
      useSessionStore.setState({ currentSessionId: 'S2' });
      vi.mocked(document.hasFocus).mockReturnValue(true);

      for (const id of ['fu1-a', 'fu1-b', 'fu1-c', 'fu1-d']) {
        await emit(needsInput(id, 'S2', 'Write'));
      }
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);

      // Must fold into ONE merged banner (NOT 0 suppressed and NOT 4 unfolded banners)
      await waitFor(() => expect(nativePosts()).toHaveLength(1));
      expect(nativePosts()[0][1]).toMatchObject({ id: 'fu1-a', sessionId: 'S2', title: '4 approvals needed' });

      // Resolving 1 approval while WKWebView STILL has stale DOM focus (native focus still false)
      // must update the same-ID banner 4→3 rather than short-circuiting on DOM windowAttended()
      act(() => {
        permissionSync!({ sessionId: 'S2', request: { id: 'approval-fu1-a', resolved: true } });
      });
      await waitFor(() => expect(nativePosts()).toHaveLength(2));
      expect(nativePosts()[1][1]).toMatchObject({ id: 'fu1-a', sessionId: 'S2', title: '3 approvals needed' });

      // Clicking banner routes to S2
      await click('fu1-a');
      await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith('S2'));

      // Switching back to truly focused Neo viewing S2 keeps suppressed-viewing intact
      nativeFocused = true;
      act(() => {
        permissionSync!({ sessionId: 'S2', request: { id: 'approval-fu1-b', resolved: true } });
      });
      await advance(50);
      expect(nativePosts()).toHaveLength(2);
    } finally {
      if (origImpl) invoke.mockImplementation(origImpl);
      platformSpy.mockRestore();
    }
  });

  it('FU1-RED3: if window blurs while macOS readWindowFocus is in-flight and returns stale true, retries background repush automatically once', async () => {
    const platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    let resolveFirstFocus!: (focused: boolean) => void;
    let focusCalls = 0;
    const origImpl = invoke.getMockImplementation();
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>, options?: unknown) => {
      if (command === 'plugin:window|is_focused') {
        focusCalls += 1;
        if (focusCalls === 1) {
          return await new Promise<boolean>((resolve) => { resolveFirstFocus = resolve; });
        }
        return false;
      }
      return origImpl!(command, args, options);
    });
    try {
      await mount();
      useSessionStore.setState({ currentSessionId: 'S2' });
      vi.mocked(document.hasFocus).mockReturnValue(true);

      await emit(needsInput('race-1', 'S2', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      await waitFor(() => expect(focusCalls).toBe(1));

      // Window blurs BEFORE the first readWindowFocus() promise resolves
      vi.mocked(document.hasFocus).mockReturnValue(false);
      act(() => { window.dispatchEvent(new Event('blur')); });

      // First read resolves with stale pre-blur true -> suppressed-viewing -> hook must auto-retry background sync!
      await act(async () => {
        resolveFirstFocus(true);
        await Promise.resolve();
      });

      await waitFor(() => expect(nativePosts()).toHaveLength(1));
      expect(nativePosts()[0][1]).toMatchObject({ id: 'race-1', sessionId: 'S2' });
      expect(focusCalls).toBe(2);
    } finally {
      if (origImpl) invoke.mockImplementation(origImpl);
      platformSpy.mockRestore();
    }
  });

  it('FU1 contract: foreground viewing session A shows banner for session B approval (click routes to B), suppresses normal completion, and suppresses same-session A approval until blur', async () => {
    const platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    let nativeFocused = true;
    const origImpl = invoke.getMockImplementation();
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>, options?: unknown) => {
      if (command === 'plugin:window|is_focused') return nativeFocused;
      return origImpl!(command, args, options);
    });
    try {
      const onOpenSession = await mount();
      useSessionStore.setState({ currentSessionId: 'S1' });
      vi.mocked(document.hasFocus).mockReturnValue(true);

      // 1) Viewing S1, approval arrives in S2 -> MUST post OS banner, click routes to S2, then user approves S2
      await emit(needsInput('sb-1', 'S2', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      await waitFor(() => expect(nativePosts()).toHaveLength(1));
      expect(nativePosts()[0][1]).toMatchObject({ id: 'sb-1', sessionId: 'S2' });
      await click('sb-1');
      await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith('S2'));
      act(() => {
        permissionSync!({ sessionId: 'S2', request: { id: 'approval-sb-1', resolved: true } });
      });
      await waitFor(() => expect(nativeRetracts()).toEqual([['retract_system_notification', { id: 'sb-1' }]]));

      // 2) Normal task completion while focused -> suppressed-focused (no OS banner)
      await emit({
        id: 'done-1',
        title: 'Task completed',
        body: 'Done',
        sessionId: 'S2',
        urgent: false,
      });
      await advance(50);
      expect(nativePosts()).toHaveLength(1);

      // 3) Viewing S1, approval arrives in S1 while genuinely focused -> suppressed-viewing (no OS banner)
      useSessionStore.setState({ currentSessionId: 'S1' });
      await emit(needsInput('sa-1', 'S1', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      expect(nativePosts()).toHaveLength(1);

      // 4) Switching away to background pushes S1's pending approval immediately
      nativeFocused = false;
      vi.mocked(document.hasFocus).mockReturnValue(false);
      act(() => { window.dispatchEvent(new Event('blur')); });
      await waitFor(() => expect(nativePosts()).toHaveLength(2));
      expect(nativePosts()[1][1]).toMatchObject({ id: 'sa-1', sessionId: 'S1' });
    } finally {
      if (origImpl) invoke.mockImplementation(origImpl);
      platformSpy.mockRestore();
    }
  });

  it('FU1-R2-I2: after true-focus suppression, blur to Finder with stale WKWebView document.hasFocus()=true still repushes via native readWindowFocus', async () => {
    const platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    let nativeFocused = true;
    const origImpl = invoke.getMockImplementation();
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>, options?: unknown) => {
      if (command === 'plugin:window|is_focused') return nativeFocused;
      return origImpl!(command, args, options);
    });
    try {
      await mount();
      useSessionStore.setState({ currentSessionId: 'S2' });
      vi.mocked(document.hasFocus).mockReturnValue(true);

      // 1) Truly focused on S2 -> suppressed-viewing (0 native posts)
      await emit(needsInput('stale-blur-1', 'S2', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      expect(nativePosts()).toHaveLength(0);

      // 2) Spurious blur while native window is STILL focused -> remains suppressed (0 native posts)
      act(() => { window.dispatchEvent(new Event('blur')); });
      await advance(20);
      expect(nativePosts()).toHaveLength(0);

      // 3) User switches to Finder: native is_focused becomes false and blur fires,
      //    while WKWebView STILL leaves document.hasFocus() === true & document.hidden === false!
      nativeFocused = false;
      act(() => { window.dispatchEvent(new Event('blur')); });
      await waitFor(() => expect(nativePosts()).toHaveLength(1));
      expect(nativePosts()[0][1]).toMatchObject({ id: 'stale-blur-1', sessionId: 'S2' });
    } finally {
      if (origImpl) invoke.mockImplementation(origImpl);
      platformSpy.mockRestore();
    }
  });

  it('FU1-R2-I3: aborts ghost banner if approval settles or hook unmounts while macOS readWindowFocus is in-flight', async () => {
    const platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    let resolveFocus: ((focused: boolean) => void) | undefined;
    const origImpl = invoke.getMockImplementation();
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>, options?: unknown) => {
      if (command === 'plugin:window|is_focused') {
        return await new Promise<boolean>((resolve) => { resolveFocus = resolve; });
      }
      return origImpl!(command, args, options);
    });
    try {
      // Part A: Last approval settles while readWindowFocus() is pending -> must NOT post ghost banner
      await mount();
      useSessionStore.setState({ currentSessionId: 'S2' });
      vi.mocked(document.hasFocus).mockReturnValue(true);

      await emit(needsInput('ghost-settle-1', 'S2', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      await waitFor(() => expect(resolveFocus).toBeTypeOf('function'));

      act(() => {
        permissionSync!({ sessionId: 'S2', request: { id: 'approval-ghost-settle-1', resolved: true } });
      });
      await act(async () => {
        resolveFocus?.(false);
        await Promise.resolve();
      });
      await advance(20);
      expect(nativePosts()).toHaveLength(0);

      // Part B: Hook unmounts while readWindowFocus() is pending -> must NOT post ghost banner
      resolveFocus = undefined;
      await emit(needsInput('ghost-unmount-1', 'S2', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS);
      await waitFor(() => expect(resolveFocus).toBeTypeOf('function'));

      cleanup();
      await act(async () => {
        resolveFocus?.(false);
        await Promise.resolve();
      });
      await advance(20);
      expect(nativePosts()).toHaveLength(0);
    } finally {
      if (origImpl) invoke.mockImplementation(origImpl);
      platformSpy.mockRestore();
    }
  });

  it('does not repush another session cleared-by-click approval on spurious blur while natively focused, then repushes on real background', async () => {
    const platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const origImpl = invoke.getMockImplementation();
    let nativeFocused = true;
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>, options?: unknown): Promise<NativeInvokeResult> => {
      if (command === 'plugin:window|is_focused') return nativeFocused;
      return origImpl!(command, args, options);
    });

    try {
      // Viewing session B while session A triggers an approval -> initial cross-session banner posts once
      await mount();
      useSessionStore.setState({ currentSessionId: 'SB' });
      vi.mocked(document.hasFocus).mockReturnValue(true);

      await emit(needsInput('cross-a1', 'SA', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS + 20);
      expect(nativePosts()).toHaveLength(1);

      // User clicks session A banner (marks clearedByClick) and switches back to viewing session B without resolving A
      await click('cross-a1');
      act(() => {
        useSessionStore.setState({ currentSessionId: 'SB' });
      });

      // Spurious window blur while native window is STILL focused -> must NOT repush A or consume background repush!
      await act(async () => {
        window.dispatchEvent(new Event('blur'));
        await Promise.resolve();
      });
      await advance(20);
      expect(nativePosts()).toHaveLength(1);

      // Now user genuinely switches to Finder (nativeFocused = false, even if WKWebView document.hasFocus() stays true) -> repushes A!
      nativeFocused = false;
      await act(async () => {
        window.dispatchEvent(new Event('blur'));
        await Promise.resolve();
      });
      await advance(20);
      expect(nativePosts()).toHaveLength(2);
    } finally {
      if (origImpl) invoke.mockImplementation(origImpl);
      platformSpy.mockRestore();
    }
  });

  it('bounds native focus checks without infinite mutual retry when two sessions have pending approvals and rapid double blur fires while focused', async () => {
    const platformSpy = vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('MacIntel');
    const origImpl = invoke.getMockImplementation();
    const pendingFocusResolvers: Array<(focused: boolean) => void> = [];
    let focusCheckCount = 0;
    let autoResolveFocused = false;
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>, options?: unknown): Promise<NativeInvokeResult> => {
      if (command === 'plugin:window|is_focused') {
        focusCheckCount += 1;
        if (autoResolveFocused) return true;
        return await new Promise<boolean>((resolve) => {
          pendingFocusResolvers.push(resolve);
        });
      }
      return origImpl!(command, args, options);
    });

    try {
      await mount();
      vi.mocked(document.hasFocus).mockReturnValue(true);

      // Session SA: suppressed while viewing SA
      useSessionStore.setState({ currentSessionId: 'SA' });
      autoResolveFocused = true;
      await emit(needsInput('dual-a1', 'SA', 'Write'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS + 20);

      // Session SB: suppressed while viewing SB
      useSessionStore.setState({ currentSessionId: 'SB' });
      await emit(needsInput('dual-b1', 'SB', 'Bash'));
      await advance(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS + 20);
      expect(nativePosts()).toHaveLength(0);

      // Switch to manual focus resolution and fire TWO rapid spurious blurs before readWindowFocus() completes
      focusCheckCount = 0;
      autoResolveFocused = false;
      act(() => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('blur'));
      });
      await waitFor(() => expect(pendingFocusResolvers).toHaveLength(2));

      // Switch subsequent focus reads to auto-resolve true, then resolve the two in-flight checks one by one (interleaved!)
      autoResolveFocused = true;
      const [resA, resB] = pendingFocusResolvers.splice(0, 2);
      await act(async () => {
        resA(true);
        await Promise.resolve();
      });
      await act(async () => {
        resB(true);
        await Promise.resolve();
      });
      await advance(100);

      // Bounded: initial 2 checks + at most 1 retry per banner = 4 total checks (never an infinite ping-pong loop!)
      expect(focusCheckCount).toBe(4);
      expect(nativePosts()).toHaveLength(0);
    } finally {
      if (origImpl) invoke.mockImplementation(origImpl);
      platformSpy.mockRestore();
    }
  });
});
