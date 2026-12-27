// @vitest-environment jsdom

import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKGROUND_TASK_WRITE_UNCONFIRMED } from '../../../src/shared/constants';
import type { Task } from '../../../src/shared/contract/backgroundTask';
import type { ToolCall } from '../../../src/shared/contract';
import { getHostConnectorCopy } from '../../../src/shared/i18n/hostConnectorCopy';
import { DelegationHeader, DelegationReceipt } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/DelegationReceipt';
import { deriveDelegationPresentation, toDelegationDisplayToolCall } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/delegationPresentation';
import { zh, en } from '../../../src/renderer/i18n';

const mocks = vi.hoisted(() => ({
  language: 'zh' as 'zh' | 'en',
  tasks: [] as Task[],
  openPreview: vi.fn(),
  sendPrompt: vi.fn(),
  setViewingMemberId: vi.fn(),
}));

vi.mock('../../../src/renderer/stores/backgroundTaskStore', () => ({
  useBackgroundTaskStore: (selector: (state: { tasks: Task[] }) => unknown) => selector({ tasks: mocks.tasks }),
}));

vi.mock('../../../src/renderer/stores/sessionStore', () => ({
  useSessionStore: (selector: (state: { currentSessionId: string; runningSessionIds: Set<string>; sessions: unknown[] }) => unknown) => (
    selector({ currentSessionId: 'session-1', runningSessionIds: new Set(), sessions: [] })
  ),
}));

vi.mock('../../../src/renderer/stores/sessionListPagination', () => ({
  useSessionListLoadStore: (selector: (state: { hasOlderSessions: boolean; settled: boolean }) => unknown) => (
    selector({ hasOlderSessions: false, settled: true })
  ),
}));

vi.mock('../../../src/renderer/stores/messageActionStore', () => ({
  useMessageActionStore: { getState: () => ({ sendPrompt: mocks.sendPrompt }) },
}));

vi.mock('../../../src/renderer/stores/memberViewStore', () => ({
  useMemberViewStore: { getState: () => ({ setViewingMemberId: mocks.setViewingMemberId }) },
}));

vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: Object.assign((selector?: (state: {
    processingSessionIds: Set<string>;
    openPreview: typeof mocks.openPreview;
    language: 'zh' | 'en';
    setLanguage: ReturnType<typeof vi.fn>;
    cloudUIStrings: undefined;
    pendingPermissionRequest: null;
    pendingPermissionSessionId: null;
    queuedPermissionRequests: Record<string, never>;
  }) => unknown) => {
    const state = {
      processingSessionIds: new Set<string>(),
      openPreview: mocks.openPreview,
      language: mocks.language,
      setLanguage: vi.fn(),
      cloudUIStrings: undefined as undefined,
      pendingPermissionRequest: null,
      pendingPermissionSessionId: null,
      queuedPermissionRequests: {},
    };
    return selector ? selector(state) : state;
  }, { getState: () => ({ language: mocks.language }) }),
}));

function makeDelegateCall(): ToolCall {
  return {
    id: 'delegate-rem-1',
    name: 'delegate_task',
    arguments: { title: 'Create a reminder', prompt: 'Remind me tomorrow 9am' },
    result: {
      toolCallId: 'delegate-rem-1',
      success: true,
      output: 'accepted',
      metadata: { sessionTask: { outcome: 'accepted', tasks: [{ taskId: 'task-rem-1', shortName: 'Submit Q1' }] } },
    },
  };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-rem-1',
    source: 'session_command_center',
    sessionId: 'session-1',
    toolCallId: 'delegate-rem-1',
    title: 'Create a reminder',
    status: 'failed',
    createdAt: 1,
    updatedAt: 2,
    completedAt: 2,
    events: [],
    outputRefs: [],
    ...overrides,
  };
}

describe('DelegationHeader & DelegationReceipt for unconfirmed reminder writes', () => {
  beforeEach(() => {
    mocks.language = 'zh';
    mocks.tasks = [];
  });

  afterEach(() => {
    cleanup();
  });

  it.each(['zh', 'en'] as const)('renders Scenario C partial reminder with unconfirmed headline, missing fields, warning tone, and no Retry button (%s)', (locale) => {
    mocks.language = locale;
    const t = locale === 'zh' ? zh : en;
    const copy = getHostConnectorCopy(locale).reminders;
    const message = copy.partialCreated('Reminders', 'Submit Q1 budget report', [
      copy.partialMissingNotes,
      copy.partialMissingTime,
    ]);
    const task = makeTask({
      summary: message,
      failure: { message, reason: BACKGROUND_TASK_WRITE_UNCONFIRMED },
    });
    mocks.tasks = [task];
    const presentation = deriveDelegationPresentation(makeDelegateCall(), [task], [], t);
    expect(presentation).not.toBeNull();
    expect(presentation?.unconfirmedWrite).toBe(true);
    expect(presentation?.retryUnavailable).toBe(true);

    const view = render(
      <div>
        <DelegationHeader presentation={presentation!} />
        <DelegationReceipt presentation={presentation!} />
      </div>,
    );

    const headline = view.getByTestId('delegation-headline').textContent ?? '';
    const detail = view.getByTestId('delegation-failure');
    expect(detail.className).toContain('text-badge-warning');
    expect(detail.className).not.toContain('text-badge-danger');
    expect(view.queryByTestId('delegation-retry')).toBeNull();
    expect(view.getByTestId('delegation-view-details')).toBeTruthy();

    if (locale === 'zh') {
      expect(headline).toContain('未确认');
      expect(headline).not.toContain('没有完成');
      expect(detail.textContent).toContain('缺少备注');
      expect(detail.textContent).toContain('缺少提醒时间');
    } else {
      expect(headline).toContain('unconfirmed');
      expect(headline).not.toContain("didn't finish");
      expect(detail.textContent).toContain('missing notes');
      expect(detail.textContent).toContain('missing reminder time');
      expect(headline + (detail.textContent ?? '')).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it.each(['zh', 'en'] as const)('renders Scenario D uncertain reminder without false failure or Retry button (%s)', (locale) => {
    mocks.language = locale;
    const t = locale === 'zh' ? zh : en;
    const message = getHostConnectorCopy(locale).reminders.uncertainCreated;
    const task = makeTask({
      summary: message,
      failure: { message, reason: BACKGROUND_TASK_WRITE_UNCONFIRMED },
    });
    mocks.tasks = [task];
    const presentation = deriveDelegationPresentation(makeDelegateCall(), [task], [], t);
    expect(presentation?.unconfirmedWrite).toBe(true);
    expect(presentation?.retryUnavailable).toBe(true);

    const view = render(
      <div>
        <DelegationHeader presentation={presentation!} />
        <DelegationReceipt presentation={presentation!} />
      </div>,
    );

    const headline = view.getByTestId('delegation-headline').textContent ?? '';
    const detail = view.getByTestId('delegation-failure').textContent ?? '';
    expect(view.queryByTestId('delegation-retry')).toBeNull();
    if (locale === 'zh') {
      expect(headline).toContain('未确认');
      expect(detail).toContain('创建结果尚不确定');
      expect(detail).toContain('写入可能稍后才生效');
    } else {
      expect(headline).toContain('unconfirmed');
      expect(detail).toContain('Creation outcome is uncertain');
      expect(detail).toContain('may still finish late');
      expect(headline + detail).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it.each([
    ['B1', 'zh'],
    ['B1', 'en'],
    ['B2', 'zh'],
    ['B2', 'en'],
  ] as const)('renders Scenario %s unconfirmed reminder with unconfirmed headline, check-Reminders copy, warning tone, and no Retry button (%s)', (scenario, locale) => {
    mocks.language = locale;
    const t = locale === 'zh' ? zh : en;
    const message = getHostConnectorCopy(locale).reminders.unconfirmed;
    const task = makeTask({
      summary: message,
      failure: { message, reason: BACKGROUND_TASK_WRITE_UNCONFIRMED },
    });
    mocks.tasks = [task];
    const presentation = deriveDelegationPresentation(makeDelegateCall(), [task], [], t);
    expect(presentation).not.toBeNull();
    expect(presentation?.unconfirmedWrite).toBe(true);
    expect(presentation?.retryUnavailable).toBe(true);

    const view = render(
      <div>
        <DelegationHeader presentation={presentation!} />
        <DelegationReceipt presentation={presentation!} />
      </div>,
    );

    const headline = view.getByTestId('delegation-headline').textContent ?? '';
    const detail = view.getByTestId('delegation-failure');
    const detailText = detail.textContent ?? '';
    const actions = Array.from(view.container.querySelectorAll('[data-testid="delegation-failed-actions"] button'))
      .map((btn) => btn.textContent?.trim() ?? '');
    console.log(`CARD_${scenario}_${locale.toUpperCase()} ${JSON.stringify({ headline, detail: detailText, actions })}`);

    expect(detail.className).toContain('text-badge-warning');
    expect(detail.className).not.toContain('text-badge-danger');
    expect(view.queryByTestId('delegation-retry')).toBeNull();
    expect(view.getByTestId('delegation-view-details')).toBeTruthy();

    for (const text of [headline, detailText]) {
      expect(text).not.toContain('没有完成');
      expect(text).not.toContain("didn't finish");
      expect(text).not.toContain('已失败');
      expect(text).not.toContain('Nothing was created');
      expect(text).not.toContain('Do not work around');
      expect(text).not.toContain('osascript');
      expect(text).not.toContain('reminders_create');
    }

    if (locale === 'zh') {
      expect(headline).toContain('未确认');
      expect(detailText).toContain('创建结果未确认');
      expect(detailText).toContain('提醒事项');
      expect(detailText).toContain('不要盲目重试');
      expect(actions).toEqual([zh.delegationFailedActions.viewDetails]);
    } else {
      expect(headline).toContain('unconfirmed');
      expect(detailText).toContain('Creation result is unconfirmed');
      expect(detailText).toContain('check Reminders first');
      expect(detailText).toContain('do not retry blindly');
      expect(headline + detailText).not.toMatch(/[\u4e00-\u9fff]/);
      expect(actions).toEqual([en.delegationFailedActions.viewDetails]);
    }
  });

  it.each(['zh', 'en'] as const)('projects handed-off unconfirmed receipt status as Unconfirmed rather than Not completed (%s)', (locale) => {
    mocks.language = locale;
    const t = locale === 'zh' ? zh : en;
    const message = getHostConnectorCopy(locale).reminders.unconfirmed;
    const task = makeTask({
      summary: message,
      failure: { message, reason: BACKGROUND_TASK_WRITE_UNCONFIRMED },
    });
    const presentation = deriveDelegationPresentation(makeDelegateCall(), [task], [], t);
    const displayCall = toDelegationDisplayToolCall({
      id: 'spawn-rem-1',
      name: 'spawn_agent',
      arguments: { task: 'Create a reminder' },
      result: {
        toolCallId: 'spawn-rem-1',
        success: true,
        output: 'Agent [task-rem-1] spawned in background: working',
      },
    }, t, presentation);
    expect(displayCall.result?.output).toBe(t.chat.delegationReceipt.unconfirmed);
    expect(displayCall.result?.output).not.toBe(t.chat.delegationReceipt.failed);
  });

  it('falls back to English renderer unconfirmed copy if host message is CJK when UI switches to English', () => {
    mocks.language = 'en';
    const zhMessage = getHostConnectorCopy('zh').reminders.unconfirmed;
    const task = makeTask({
      summary: zhMessage,
      failure: { message: zhMessage, reason: BACKGROUND_TASK_WRITE_UNCONFIRMED },
    });
    mocks.tasks = [task];
    const presentation = deriveDelegationPresentation(makeDelegateCall(), [task], [], en);
    const view = render(
      <div>
        <DelegationHeader presentation={presentation!} />
        <DelegationReceipt presentation={presentation!} />
      </div>,
    );
    const detail = view.getByTestId('delegation-failure').textContent ?? '';
    expect(detail).toBe(en.chat.delegationReceipt.unconfirmedDetail);
    expect(detail).toContain('unconfirmed');
    expect(detail).toContain('Check Reminders first');
    expect(detail).not.toMatch(/[\u4e00-\u9fff]/);
    expect(view.queryByTestId('delegation-retry')).toBeNull();
  });

  it.each(['zh', 'en'] as const)('preserves failed headline, danger tone, and Retry button for confirmed failures (%s)', (locale) => {
    mocks.language = locale;
    const t = locale === 'zh' ? zh : en;
    const failureText = locale === 'zh' ? 'Reminders 读取失败' : 'Reminders could not complete the request.';
    const task = makeTask({
      summary: failureText,
      failure: { message: failureText, reason: 'session_command_task_failed' },
    });
    mocks.tasks = [task];
    const presentation = deriveDelegationPresentation(makeDelegateCall(), [task], [], t);
    expect(presentation?.unconfirmedWrite).toBeUndefined();
    expect(presentation?.retryUnavailable).toBe(false);

    const view = render(
      <div>
        <DelegationHeader presentation={presentation!} />
        <DelegationReceipt presentation={presentation!} />
      </div>,
    );

    const headline = view.getByTestId('delegation-headline').textContent ?? '';
    expect(headline).toContain(locale === 'zh' ? '没有完成' : "didn't finish");
    expect(view.getByTestId('delegation-failure').className).toContain('text-badge-danger');
    expect(view.getByTestId('delegation-retry')).toBeTruthy();
  });
});
