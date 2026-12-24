// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { TraceTurn } from '../../../src/shared/contract/trace';
import { IPC_DOMAINS } from '../../../src/shared/ipc';
import { SURFACE_USER_BROWSER_AGENT_ID } from '../../../src/shared/contract/surfaceExecution';
import { TurnBrowserActivity } from '../../../src/renderer/components/features/surfaceExecution/TurnBrowserActivity';
import { BrowserAgentWindow } from '../../../src/renderer/components/workbench/BrowserAgentWindow';
import { WorkbenchTabs } from '../../../src/renderer/components/WorkbenchTabs';
import { useWorkbenchBrowserSession } from '../../../src/renderer/hooks/useWorkbenchBrowserSession';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useManagedBrowserOwnerStore } from '../../../src/renderer/stores/managedBrowserOwnerStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useSurfaceExecutionStore } from '../../../src/renderer/stores/surfaceExecutionStore';
import { surfaceExecutionScopeKeyV1 } from '../../../src/renderer/utils/surfaceExecutionProjection';
import { surfaceSession } from './surfaceExecution/fixtures';

const bridge = vi.hoisted(() => ({ invokeDomain: vi.fn(), invoke: vi.fn(), on: vi.fn() }));
vi.mock('../../../src/renderer/services/ipcService', () => ({ default: bridge }));

const conversationId = 'conversation-1';
const PARALLEL = 'browser-agent-window-parallel';
const FOREIGN = 'browser-agent-window-foreign';
const turn: TraceTurn = { turnId: 't', turnNumber: 1, startTime: 500, status: 'streaming',
  nodes: [{ id: 'u', type: 'user', content: '比较两家供应商的订阅价格', timestamp: 500 }] };
type Projection = ReturnType<typeof surfaceSession>;
type FrameListener = (frame: unknown) => void;
let listeners: FrameListener[];
let managed: Record<string, unknown>;

function publish(...sessions: Projection[]) {
  act(() => useSurfaceExecutionStore.setState({
    sessionsByScope: Object.fromEntries(sessions.map(item => [surfaceExecutionScopeKeyV1(item.scope), item])),
    nativeByConversation: { [conversationId]: { sessions, conversationId, mode: 'native', version: 1, updatedAt: Date.now() } },
  }));
}
function emit(id: string, data: string) {
  act(() => listeners.forEach(listener => listener({
    version: 1, conversationId, surfaceSessionId: `surface-${id}`, tabRef: `tab-${id}`, documentRevision: `document-${id}`,
    capturedAtMs: Date.now(), mimeType: 'image/jpeg', width: 900, height: 520, dataUrl: `data:image/jpeg;base64,${data}`,
  })));
}
async function show() {
  render(<><TurnBrowserActivity turn={turn} turns={[turn]} conversationId={conversationId} /><BrowserAgentWindow /></>);
  await act(async () => undefined);
}
const address = () => screen.getByTestId<HTMLInputElement>('browser-agent-window-address-input');
const sentInput = () => bridge.invokeDomain.mock.calls.some(call => /input|openLink|control/i.test(String(call[1])));

beforeEach(() => {
  listeners = [];
  managed = { running: false, tabCount: 0, activeTab: null };
  useSurfaceExecutionStore.getState().reset();
  useManagedBrowserOwnerStore.getState().resetManagedBrowserOwnerForTests();
  useSessionStore.setState({ currentSessionId: conversationId, messages: [] });
  useAppStore.setState({ language: 'zh', activeWorkbenchTab: 'browser', workbenchTabs: ['browser'],
    workbenchCollapsed: false, workingDirectory: null });
  bridge.invoke.mockResolvedValue(undefined);
  bridge.invokeDomain.mockReset().mockImplementation(async (domain, action, payload) => {
    if (action === 'getManagedBrowserSession') return managed;
    if (domain !== IPC_DOMAINS.SURFACE_EXECUTION) throw new Error(`Not part of this test: ${action}`);
    return { version: 1, surfaceSessionId: payload?.surfaceSessionId, streaming: action === 'startLiveStream' };
  });
  bridge.on.mockReset().mockImplementation((_channel, listener: FrameListener) => {
    listeners.push(listener);
    return () => { listeners = listeners.filter(item => item !== listener); };
  });
});
afterEach(cleanup);

it.each([
  ['zh', '展开', '本会话还开着别的浏览器窗口', '属于另一个会话'],
  ['en', 'Expand', 'Another browser window is open in this conversation', 'belongs to another conversation'],
] as const)('explains two windows of one conversation without blaming another one (%s)', async (language, expand, title, wrong) => {
  useAppStore.setState({ language });
  publish(surfaceSession({ id: 'north', updatedAt: 3000 }), surfaceSession({ id: 'south', updatedAt: 2000 }));
  await show();
  fireEvent.click(screen.getByText(expand));
  await waitFor(() => expect(screen.getByTestId('browser-activity-folded').textContent).toContain('south.example.test'));

  expect(document.body.textContent).not.toContain(wrong);
  expect(screen.queryByTestId(FOREIGN)).toBeNull();
  expect(screen.getByTestId(PARALLEL).textContent).toContain(title);
  expect(address().title).not.toContain(language === 'zh' ? '启动它的那个会话' : 'conversation that started it');

  emit('south', 'SOUTH');
  emit('north', 'LATE');
  expect(screen.getByTestId('browser-agent-window-frame').getAttribute('src')).toContain('SOUTH');
  expect(address().value).toBe('south.example.test');

  // The restriction stays: neither the address bar nor the picture reaches a browser.
  expect(address().disabled).toBe(true);
  fireEvent.click(screen.getByTestId('browser-agent-window-stage'), { clientX: 5, clientY: 5 });
  expect(sentInput()).toBe(false);
});

it('names the rail tab after the window on display, not the other one that navigated last', async () => {
  managed = { running: true, sessionId: 'north', tabCount: 1, activeTab: { id: 'tab-north',
    url: 'https://north.example.test/plans', title: 'North plans', faviconUrl: 'https://north.example.test/icon.png' } };
  const north = surfaceSession({ id: 'north', title: 'North plans', updatedAt: 3000 });
  const south = surfaceSession({ id: 'south', title: 'South plans', updatedAt: 2000 });
  publish(north, south);
  act(() => useSurfaceExecutionStore.setState({ selectedBrowserScope: surfaceExecutionScopeKeyV1(south.scope) }));
  render(<WorkbenchTabs><BrowserAgentWindow /></WorkbenchTabs>);
  await waitFor(() => expect(bridge.invokeDomain.mock.calls.some(call => call[1] === 'getManagedBrowserSession')).toBe(true));
  await act(async () => undefined);
  expect(screen.queryByText('North plans')).toBeNull();
  expect(screen.getByText('South plans')).toBeTruthy();
  expect(screen.queryByTestId('rail-tab-favicon')).toBeNull();
  expect(address().value).toBe('south.example.test');

  act(() => useSurfaceExecutionStore.setState({ selectedBrowserScope: surfaceExecutionScopeKeyV1(north.scope) }));
  expect(screen.getByText('North plans')).toBeTruthy();
  expect(screen.getByTestId('rail-tab-favicon').getAttribute('src')).toContain('north.example.test');
  expect(address().value).toBe('north.example.test');
});

/** The window starts while its own conversation is open, then the user moves to this one. */
async function showForeignWindow() {
  managed = { running: true, sessionId: 'theirs', tabCount: 1,
    activeTab: { id: 'tab-theirs', url: 'https://theirs.example.test/', title: 'Theirs' } };
  useSessionStore.setState({ currentSessionId: 'conversation-2' });
  await show();
  await waitFor(() => expect(useManagedBrowserOwnerStore.getState().ownerSessionId).toBe('conversation-2'));
  expect(screen.queryByTestId(FOREIGN)).toBeNull();
  act(() => useSessionStore.setState({ currentSessionId: conversationId }));
}

it('still names another conversation when the window really belongs to it', async () => {
  await showForeignWindow();
  expect(screen.getByTestId(FOREIGN).textContent).toContain('这个浏览器现场属于另一个会话');
  expect(screen.queryByTestId(PARALLEL)).toBeNull();
  expect(address().disabled).toBe(true);
  expect(address().title).toContain('操作请回到启动它的那个会话');
  fireEvent.click(screen.getByTestId('browser-agent-window-stage'), { clientX: 5, clientY: 5 });
  expect(sentInput()).toBe(false);
});

it.each(['starts reading', 'fails to read'])('keeps the owner when the chat input of the next conversation %s the browser state', async (outcome) => {
  await showForeignWindow();
  if (outcome === 'fails to read') bridge.invokeDomain.mockRejectedValue(new Error('offline'));
  // Every conversation switch mounts another reader of the same state, before it knows anything.
  const Reader = () => { useWorkbenchBrowserSession(); return null; };
  render(<Reader />);
  await act(async () => undefined);
  expect(useManagedBrowserOwnerStore.getState().ownerSessionId).toBe('conversation-2');
  expect(screen.getByTestId(FOREIGN)).toBeTruthy();
  expect(address().disabled).toBe(true);
});

it('forgets the owner once the window has really stopped', async () => {
  await showForeignWindow();
  managed = { running: false, tabCount: 0, activeTab: null };
  await act(async () => listeners.forEach(listener => listener({ session: managed })));
  expect(useManagedBrowserOwnerStore.getState().ownerSessionId).toBeNull();
  expect(screen.queryByTestId(FOREIGN)).toBeNull();
  expect(address().disabled).toBe(false);
});

it.each([PARALLEL, FOREIGN])('writes the reason below the address bar, leaving the address and menu their width: %s', async (kind) => {
  if (kind === FOREIGN) await showForeignWindow();
  else {
    publish(surfaceSession({ id: 'north', updatedAt: 3000 }), surfaceSession({ id: 'south', updatedAt: 2000 }));
    await show();
  }
  const bar = screen.getByTestId('browser-agent-window-addressbar');
  const notice = screen.getByTestId(kind);
  expect(bar.contains(notice)).toBe(false);
  expect(bar.contains(screen.getByTestId('browser-agent-window-more'))).toBe(true);
  // The way out is readable text, not only a tooltip.
  expect(notice.textContent).toContain(address().title);
});

const sameWindow = surfaceSession({ id: 'again', updatedAt: 1000 });
if (sameWindow.session.activeTarget?.kind === 'browser') sameWindow.session.activeTarget.browserInstanceId = 'browser-south';
const openedByUser = surfaceSession({ id: 'manual', updatedAt: 1000 });
openedByUser.scope.agentId = openedByUser.session.agentId = SURFACE_USER_BROWSER_AGENT_ID;

it.each([
  ['a single window', [], false],
  ['two runs in the same window', [sameWindow], false],
  ['a finished second window', [surfaceSession({ id: 'done', state: 'completed', updatedAt: 1000 })], false],
  ['a Chrome tab next to it', [surfaceSession({ id: 'tab', provider: 'browser-relay', updatedAt: 1000 })], false],
  ['another conversation at work', [surfaceSession({ id: 'other', conversationId: 'conversation-2', updatedAt: 1000 })], false],
  ['a paused second window', [surfaceSession({ id: 'paused', state: 'paused', updatedAt: 1000 })], true],
  ['a page the user opened in a second window', [openedByUser], true],
] as [string, Projection[], boolean][])('restricts input only for a second window here: %s', async (_name, others, restricted) => {
  publish(surfaceSession({ id: 'south', updatedAt: 3000 }), ...others);
  await show();
  expect(Boolean(screen.queryByTestId(PARALLEL))).toBe(restricted);
  expect(screen.queryByTestId(FOREIGN)).toBeNull();
  expect(address().disabled).toBe(restricted);
});

it.each([
  ['named', 'Vercel', 'https://vercel.com/', 'Vercel', 'https://vercel.com/', 'vercel.com'],
  ['missing metadata', '', '', '浏览器', 'Neo 操作的浏览器', ''],
] as const)('labels the rail tab after the ended scene instead of another conversation (%s)', async (_kind, title, origin, tabLabel, tabTitle, addr) => {
  managed = { running: true, sessionId: 'example', tabCount: 1,
    activeTab: { id: 'tab-example', url: 'https://example.com/', title: 'Example Domain', faviconUrl: 'https://example.com/icon.png' } };
  const live = surfaceSession({ id: 'example', conversationId: 'conversation-2', title: 'Example Domain', updatedAt: 3000 });
  if (live.session.activeTarget?.kind === 'browser') live.session.activeTarget.origin = 'https://example.com/';
  const ended = surfaceSession({ id: 'vercel', conversationId, title, state: 'failed', updatedAt: 2000 });
  if (ended.session.activeTarget?.kind === 'browser') {
    ended.session.activeTarget.title = title;
    ended.session.activeTarget.origin = origin;
  }
  const endedKey = surfaceExecutionScopeKeyV1(ended.scope);
  act(() => {
    useSessionStore.setState({ currentSessionId: 'conversation-2' });
    useSurfaceExecutionStore.setState({
      sessionsByScope: {
        [surfaceExecutionScopeKeyV1(live.scope)]: live,
        [endedKey]: ended,
      },
      frameByScope: {
        [endedKey]: {
          version: 1, conversationId, surfaceSessionId: ended.session.sessionId,
          tabRef: 'tab-vercel', documentRevision: 'document-vercel',
          capturedAtMs: Date.now(), mimeType: 'image/jpeg', width: 900, height: 520,
          dataUrl: 'data:image/jpeg;base64,VERCEL',
        },
      },
    });
  });
  render(<WorkbenchTabs><BrowserAgentWindow /></WorkbenchTabs>);
  await waitFor(() => expect(useManagedBrowserOwnerStore.getState().ownerSessionId).toBe('conversation-2'));
  const browserTab = () => screen.getByTestId('workbench-tab-browser');
  expect(browserTab().textContent).toContain('Example Domain');
  expect(browserTab().getAttribute('title')).toBe('https://example.com/');
  expect(screen.getByTestId('rail-tab-favicon').getAttribute('src')).toContain('example.com');

  act(() => useSessionStore.setState({ currentSessionId: conversationId }));
  await act(async () => undefined);
  expect(browserTab().textContent).not.toContain('Example Domain');
  expect(browserTab().textContent).toContain(tabLabel);
  expect(browserTab().getAttribute('title')).toBe(tabTitle);
  expect(screen.queryByTestId('rail-tab-favicon')).toBeNull();
  expect(address().value).toBe(addr);
  expect(address().disabled).toBe(true);
  expect(screen.getByTestId(FOREIGN)).toBeTruthy();

  act(() => useSessionStore.setState({ currentSessionId: 'conversation-2' }));
  await act(async () => undefined);
  expect(browserTab().textContent).toContain('Example Domain');
  expect(browserTab().getAttribute('title')).toBe('https://example.com/');
  expect(screen.getByTestId('rail-tab-favicon').getAttribute('src')).toContain('example.com');
  expect(screen.queryByTestId(FOREIGN)).toBeNull();
});
