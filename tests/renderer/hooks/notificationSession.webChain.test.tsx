// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UserQuestionRequest } from '../../../src/shared/contract';
import { IPC_CHANNELS, type NotificationShowEvent } from '../../../src/shared/ipc';
import { UserQuestionCard } from '../../../src/renderer/components/UserQuestionCard';
import { SettingsShell } from '../../../src/renderer/components/features/settings/SettingsShell';
import { NEEDS_INPUT_NATIVE_FALLBACK } from '../../../src/shared/constants';
import { useCronOsNotification } from '../../../src/renderer/hooks/useCronOsNotification';
import { zh } from '../../../src/renderer/i18n/zh';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { type SessionWithMeta, useSessionStore } from '../../../src/renderer/stores/sessionStore';
import { useWorkbenchFocusStore } from '../../../src/renderer/stores/workbenchFocusStore';
import { openNotificationSession } from '../../../src/renderer/utils/openNotificationSession';

const sessions = ['welcome', 'follow-up'].map((id): SessionWithMeta => ({
  id, title: id, modelConfig: useAppStore.getState().modelConfig,
  createdAt: 1, updatedAt: 1, messageCount: 0, turnCount: 0,
}));
const requests = ['欢迎新同事的会议安排在什么时候？', '欢迎会要邀请哪些同事？']
  .map((question, index) => ({
    id: `question-${index}`,
    sessionId: sessions[index].id,
    questions: [{ question, header: '欢迎会', options: [{ label: '周五下午', description: '' }] }],
    timestamp: 1,
  } satisfies UserQuestionRequest));

const notices: BrowserNotification[] = [];
class BrowserNotification extends EventTarget {
  static permission = 'granted';

  constructor(readonly title: string, readonly options: NotificationOptions) {
    super();
    notices.push(this);
  }
}

let onShow: ((event: NotificationShowEvent) => void) | undefined;

function NotificationSurface() {
  useCronOsNotification(zh.cronCenter, openNotificationSession);
  const showSettings = useAppStore(s => s.showSettings);
  const showAutomation = useAppStore(s => s.showCronCenter);
  const current = useSessionStore(s => s.currentSessionId);
  const requestsBySession = useSessionStore(s => s.pendingUserQuestionsBySessionId);
  return (
    <SettingsShell active={showSettings} className="">
      {showAutomation ? <h1>{zh.cronCenter.title}</h1> : (
        requestsBySession.get(current ?? '')?.map(request => <UserQuestionCard key={request.id} request={request} />)
      )}
    </SettingsShell>
  );
}

function deliver(index: number) {
  const request = requests[index];
  act(() => onShow?.({
    id: request.id,
    sessionId: request.sessionId,
    title: '等待回答',
    body: request.questions[0].question,
    urgent: true,
  }));
  // needs-input 横幅按会话攒一个折叠窗才发：推过整个窗口。
  act(() => { vi.advanceTimersByTime(NEEDS_INPUT_NATIVE_FALLBACK.FOLD_WINDOW_MS); });
  const notice = notices.find(candidate => candidate.options.body === request.questions[0].question);
  expect(notice).toBeDefined();
  return notice!;
}

async function click(notice: BrowserNotification) {
  await act(async () => { notice.dispatchEvent(new Event('click')); });
}

function expectAnswerable(index: number) {
  const question = screen.getByText(requests[index].questions[0].question);
  expect(question.closest('[inert]'), 'the target question remains covered by Settings').toBeNull();
  expect(getComputedStyle(question).visibility).toBe('visible');
  expect(screen.getByRole('button', { name: zh.userQuestion.submit }).closest('[inert]')).toBeNull();
  expect(useSessionStore.getState().currentSessionId).toBe(requests[index].sessionId);
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  notices.length = 0;
  vi.stubGlobal('Notification', BrowserNotification);
  vi.stubGlobal('codeAgentAPI', {
    on: (channel: string, callback: (event: NotificationShowEvent) => void) => {
      if (channel === IPC_CHANNELS.NOTIFICATION_SHOW) onShow = callback;
      return () => {};
    },
    invoke: async () => undefined,
  });
  vi.stubGlobal('codeAgentDomainAPI', {
    invoke: async (_domain: string, action: string, payload?: { sessionId: string }) => ({
      success: true,
      data: action === 'load' ? sessions.find(session => session.id === payload?.sessionId) : [],
    }),
  });
  useAppStore.getState().setShowSettings(false);
  useAppStore.setState({ language: 'zh' });
  useSessionStore.setState({ sessions, currentSessionId: sessions[0].id, pendingUserQuestionsBySessionId: new Map() });
  requests.forEach(request => useSessionStore.getState().addPendingUserQuestion(request));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  onShow = undefined;
});

describe('browser notification to App session landing', () => {
  it.each([0, 1])('reveals the waiting question behind Settings for target %i', async (index) => {
    useAppStore.getState().openSettingsWithReturn('model', 'cronCenter');
    render(<NotificationSurface />);
    await screen.findByRole('heading', { name: zh.settings.tabs.model }, { timeout: 15_000 });
    const coveredQuestion = screen.getByText(requests[0].questions[0].question);
    expect(coveredQuestion.closest('[inert]')).not.toBeNull();

    const notice = deliver(index);
    expect(useAppStore.getState().showSettings).toBe(true);
    expect(useSessionStore.getState().currentSessionId).toBe(sessions[0].id);
    await click(notice);
    expectAnswerable(index);
    expect(useAppStore.getState()).toMatchObject({
      showSettings: false, showCronCenter: false, settingsReturnTo: null,
    });
  }, 20_000);

  it('closes Automation and opens each notice in its own session', async () => {
    useAppStore.getState().setShowCronCenter(true);
    useWorkbenchFocusStore.getState().setWorkbenchFocused(true);
    render(<NotificationSurface />);
    expect(screen.getByRole('heading', { name: zh.cronCenter.title })).toBeTruthy();
    const first = deliver(0);
    const second = deliver(1);

    await click(first);
    expectAnswerable(0);
    expect(useAppStore.getState().showCronCenter).toBe(false);
    expect(useWorkbenchFocusStore.getState().workbenchFocused).toBe(false);

    await click(second);
    expectAnswerable(1);
  });
});
