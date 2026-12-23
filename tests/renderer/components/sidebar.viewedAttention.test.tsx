// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { IPC_CHANNELS } from '../../../src/shared/ipc';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants';
import { Sidebar } from '../../../src/renderer/components/Sidebar';
import { ToastContainer } from '../../../src/renderer/components/Toast';
import { PermissionQueueSync } from '../../../src/renderer/components/PermissionQueueSync';
import { DecisionSlot } from '../../../src/renderer/components/features/chat/DecisionSlot';
import { useCronOsNotification } from '../../../src/renderer/hooks/useCronOsNotification';
import { useAppIpcListeners } from '../../../src/renderer/hooks/useAppIpcListeners';
import { useToastStore } from '../../../src/renderer/hooks/useToast';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { openNotificationSession } from '../../../src/renderer/utils/openNotificationSession';
import { en } from '../../../src/renderer/i18n/en';

const listeners = vi.hoisted(() => new Map<string, Set<(payload: unknown) => void>>());
vi.mock('../../../src/renderer/services/ipcService', () => {
  const ipcService = {
    invoke: vi.fn(async () => undefined),
    isAvailable: () => false,
    invokeDomain: vi.fn(async (_, action) => action === 'getTree' ? undefined : []),
    on(channel: string, callback: (payload: unknown) => void) {
      const handlers = listeners.get(channel) ?? new Set();
      listeners.set(channel, handlers);
      handlers.add(callback);
      return () => { handlers.delete(callback); };
    },
  };
  return { ipcService, default: ipcService };
});

function emit(channel: string, payload: unknown) {
  act(() => listeners.get(channel)?.forEach(listener => listener(payload)));
}

const api = window.domainAPI;
const session = {
  id: 'supplier', title: 'Supplier review', createdAt: 1, updatedAt: 2, messageCount: 2, turnCount: 1,
  modelConfig: { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL },
};
const failure = { id: 'failure-1', sessionId: session.id, urgent: true, failure: true, markSessionUnread: true,
  title: 'Task failed', body: 'Certificate missing' };
let attended = true;
function Shell() {
  useCronOsNotification(en.cronCenter, openNotificationSession);
  useAppIpcListeners({
    setToolCreateRequest: vi.fn(), setMcpElicitation: vi.fn(), setMcpOAuthConsent: vi.fn(),
    setConfirmActionRequest: vi.fn(), openWorkbenchTab: vi.fn(), setTaskPanelTab: vi.fn(),
  });
  const question = useSessionStore(state => state.pendingUserQuestionsBySessionId.get(state.currentSessionId ?? '')?.[0]);
  return <><PermissionQueueSync /><Sidebar /><ToastContainer /><DecisionSlot userQuestion={question} /></>;
}

async function mount(failed: boolean) {
  const sessions = [
    { ...session, status: failed ? 'error' as const : 'idle' as const },
    { ...session, id: 'desk', title: 'Weekly plan' },
  ];
  const invoke = vi.fn();
  invoke.mockImplementation(async (_, action, payload) => ({
    success: true,
    data: action === 'list' ? sessions : action === 'load'
      ? { ...sessions.find(item => item.id === payload.sessionId), messages: [
        { id: 'request', role: 'user', content: 'Check whether the supplier review can proceed and summarize what is missing', timestamp: 1 },
        { id: 'result', role: 'assistant', content: failed ? failure.body : 'Ready', timestamp: 2 },
      ] } : [],
  }));
  window.domainAPI = { ...api, invoke };
  useSessionStore.setState({ ...useSessionStore.getInitialState(), sessions, currentSessionId: failed ? 'desk' : session.id });
  await useSessionStore.getState().loadSessions();
  await act(async () => { render(<Shell />); });
}

beforeEach(() => {
  localStorage.clear();
  attended = true;
  vi.spyOn(document, 'hasFocus').mockImplementation(() => attended);
  useAppStore.setState({ ...useAppStore.getInitialState(), language: 'en' });
});
afterEach(() => {
  cleanup();
  listeners.clear();
  vi.restoreAllMocks();
  window.domainAPI = api;
  useToastStore.setState({ toasts: [] });
});

const row = (id = session.id) => screen.getByText(id === 'desk' ? 'Weekly plan' : session.title).closest('[data-session-id]')!;
const red = () => row().querySelector('.bg-mark-danger');
const accent = () => row().querySelector('.bg-mark-accent');
function focus(value: boolean) {
  attended = value;
  fireEvent(window, new Event(value ? 'focus' : 'blur'));
}

it.each(['catch-up View', 'sidebar row'])('acknowledges failure via %s across restart', async route => {
  await mount(true);
  focus(false);
  emit(IPC_CHANNELS.NOTIFICATION_SHOW, failure);
  expect(red()).toBeTruthy();
  expect(screen.queryByText('View')).toBeNull();
  focus(true);
  fireEvent.click(route === 'sidebar row' ? row() : await screen.findByText('View'));
  await waitFor(() => expect(useSessionStore.getState().messages.at(-1)?.content).toBe(failure.body));
  expect(useSessionStore.getState().currentSessionId).toBe(session.id);
  expect(red()).toBeNull();
  cleanup();
  await mount(true);
  expect(red()).toBeNull();
  emit(IPC_CHANNELS.NOTIFICATION_SHOW, failure);
  expect(red()).toBeNull();
  emit(IPC_CHANNELS.NOTIFICATION_SHOW, { ...failure, id: 'failure-2' });
  expect(red()).toBeTruthy();
});

it('acknowledges the selected row only after leaving a secondary page', async () => {
  useAppStore.setState({ showCapabilityHub: true });
  await mount(true);
  act(() => useSessionStore.setState({ currentSessionId: session.id }));
  expect(red()).toBeTruthy();
  fireEvent.click(row());
  await waitFor(() => expect(red()).toBeNull());
  act(() => useSessionStore.setState({ currentSessionId: 'desk', sessions: [{ ...session, status: 'error', updatedAt: 3 }] }));
  expect(red()).toBeTruthy();
});

it.each(['permission', 'question'])('keeps the visible %s actionable without an accent dot', async kind => {
  await mount(false);
  const inject = (id: string) => kind === 'permission'
    ? emit(IPC_CHANNELS.AGENT_EVENT, { type: 'permission_request', sessionId: session.id,
      data: { id, type: 'command', tool: 'computer_use', timestamp: 1, details: { targetApp: { name: 'Calendar' } } } })
    : emit(IPC_CHANNELS.USER_QUESTION_ASK, { id, sessionId: session.id, timestamp: 1, questions: [
      { header: 'Date', question: 'When is delivery due?', options: [{ label: 'Monday' }, { label: 'Friday' }] },
    ] });
  inject(kind + '-1');
  const action = await screen.findByText(kind === 'permission' ? 'Allow' : 'Monday');
  expect(action.closest('button')?.disabled).toBe(false);
  expect(accent()).toBeNull();
  focus(false);
  expect(accent()).toBeTruthy();
  focus(true);
  fireEvent.click(row('desk'));
  await waitFor(() => expect(useSessionStore.getState().currentSessionId).toBe('desk'));
  inject(kind + '-2');
  expect(accent()?.getAttribute('aria-label')).toBe('Awaiting confirmation');
});

it('a late automation receipt leaves the active conversation and draft untouched', async () => {
  const { composerDraftStorageKey, writeComposerDraft, readComposerDraft } =
    await import('../../../src/renderer/components/features/chat/ChatInput/composerDraftStore');
  await mount(true);
  const key = composerDraftStorageKey('desk', false);
  writeComposerDraft(key, 'Next week');
  const before = useSessionStore.getState().messages;
  emit(IPC_CHANNELS.SESSION_AUTOMATION_MESSAGE, {
    sessionId: session.id, message: { id: 'late', role: 'assistant', content: 'Finished', timestamp: 3 },
  });
  const state = useSessionStore.getState();
  expect(state.currentSessionId).toBe('desk');
  expect(state.messages).toBe(before);
  expect(state.unreadSessionIds.has(session.id)).toBe(true);
  expect(readComposerDraft(key)).toBe('Next week');
});
