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
const invoke = vi.fn(async (command: string, args?: Record<string, unknown>, _options?: unknown) => {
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
  useToastStore.setState({ toasts: [] });
  vi.clearAllMocks();
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      invoke,
      transformCallback: (callback: (event: unknown) => void) => {
        const id = callbacks.size + 1;
        callbacks.set(id, callback);
        return id;
      },
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: vi.fn() },
    codeAgentAPI: {
      on: (channel: string, callback: (event: NotificationShowEvent) => void) => {
        if (channel === IPC_CHANNELS.NOTIFICATION_SHOW) show = callback;
        return () => {};
      },
    },
    domainAPI: { invoke: domainInvoke },
  });
  useAppStore.setState({
    language: 'en', showSettings: false, showCronCenter: false, showCapabilityHub: false,
    cronCenterRunsRequested: false,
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
});
