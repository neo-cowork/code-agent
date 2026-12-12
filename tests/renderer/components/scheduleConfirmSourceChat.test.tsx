// @vitest-environment jsdom
import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CRON_SOURCE_CHAT_CONTEXT } from '@shared/constants';
import { ScheduleConfirmCard } from '../../../src/renderer/components/features/chat/ChatInput/ScheduleConfirmCard';
import { buildScheduleConfirmRows } from '../../../src/renderer/components/features/chat/ChatInput/scheduleConfirm';
import type { PendingScheduleDraft } from '../../../src/renderer/components/features/chat/ChatInput/useScheduleDraft';
import { languages } from '../../../src/renderer/i18n';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

function makeDraft(overrides: Partial<PendingScheduleDraft> = {}, inputOverrides: Partial<PendingScheduleDraft['input']> = {}): PendingScheduleDraft {
  return {
    sourceSessionId: 'session-topics-1',
    description: 'Check topic updates daily at 9am',
    input: {
      name: 'Topic tracker',
      enabled: true,
      runsOn: 'local',
      scheduleType: 'cron',
      schedule: { type: 'cron', expression: '0 9 * * *' },
      action: { type: 'agent', agentType: 'default', prompt: 'Check progress on the topics we discussed' },
      ...inputOverrides,
    },
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  useAppStore.setState({ language: 'zh' });
  useSessionStore.setState({ sessions: [] });
});

describe('③ buildScheduleConfirmRows & ScheduleConfirmCard sourceChat row (zh and en)', () => {
  it.each([
    ['zh', '参考对话', '本地 AI 笔记与周报选题', '当前对话'],
    ['en', 'Reference conversation', 'Local AI notes and weekly digests', 'Current conversation'],
  ] as const)('buildScheduleConfirmRows includes sourceChat row with title or fallback and cap (%s)', (lang, expectedLabel, title, expectedFallback) => {
    const labels = languages[lang].scheduleConfirm;
    const namedRows = buildScheduleConfirmRows(makeDraft(), labels, lang, undefined, undefined, title);
    const namedRow = namedRows.find((row) => row.key === 'sourceChat');
    expect(namedRow?.label).toBe(expectedLabel);
    expect(namedRow?.value).toContain(title);
    expect(namedRow?.value).toContain(String(CRON_SOURCE_CHAT_CONTEXT.MAX_MESSAGES));

    const untitledRows = buildScheduleConfirmRows(makeDraft(), labels, lang, undefined, undefined, undefined);
    const untitledRow = untitledRows.find((row) => row.key === 'sourceChat');
    expect(untitledRow?.label).toBe(expectedLabel);
    expect(untitledRow?.value).toContain(expectedFallback);
    expect(untitledRow?.value).toContain(String(CRON_SOURCE_CHAT_CONTEXT.MAX_MESSAGES));

    // Omitted when sourceSessionId is absent, runsOn is cloud, or action is non-agent.
    expect(buildScheduleConfirmRows(makeDraft({ sourceSessionId: null }), labels, lang, undefined, undefined, title).find((row) => row.key === 'sourceChat')).toBeUndefined();
    expect(buildScheduleConfirmRows(makeDraft({}, { runsOn: 'cloud' }), labels, lang, undefined, undefined, title).find((row) => row.key === 'sourceChat')).toBeUndefined();
    expect(buildScheduleConfirmRows(makeDraft({}, { action: { type: 'shell', command: 'echo hi' } }), labels, lang, undefined, undefined, title).find((row) => row.key === 'sourceChat')).toBeUndefined();
  });

  it.each([
    ['zh', '参考对话', '本地优先 AI 笔记选题', '新对话', '当前对话'],
    ['en', 'Reference conversation', 'Newsletter topic brainstorm', 'New conversation', 'Current conversation'],
  ] as const)('ScheduleConfirmCard renders [data-schedule-row="sourceChat"] with resolved title and untitled fallback (%s)', (language, expectedLabel, sessionTitle, placeholderTitle, expectedFallback) => {
    useAppStore.setState({ language });
    useSessionStore.setState({
      sessions: [
        {
          id: 'session-topics-1',
          title: sessionTitle,
          modelConfig: { provider: 'openai', model: 'gpt-5' },
          createdAt: 1,
          updatedAt: 1,
          messageCount: 4,
          turnCount: 2,
        } as never,
      ],
    });

    const named = render(
      <ScheduleConfirmCard
        draft={makeDraft()}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const namedRow = named.container.querySelector('[data-schedule-row="sourceChat"]');
    expect(namedRow).not.toBeNull();
    expect(namedRow?.textContent).toContain(expectedLabel);
    expect(namedRow?.textContent).toContain(sessionTitle);
    expect(namedRow?.textContent).toContain(String(CRON_SOURCE_CHAT_CONTEXT.MAX_MESSAGES));
    named.unmount();

    // Untitled / placeholder session title falls back cleanly to current conversation copy.
    useSessionStore.setState({
      sessions: [
        {
          id: 'session-topics-1',
          title: placeholderTitle,
          modelConfig: { provider: 'openai', model: 'gpt-5' },
          createdAt: 1,
          updatedAt: 1,
          messageCount: 1,
          turnCount: 1,
        } as never,
      ],
    });
    const untitled = render(
      <ScheduleConfirmCard
        draft={makeDraft()}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    const untitledRow = untitled.container.querySelector('[data-schedule-row="sourceChat"]');
    expect(untitledRow?.textContent).toContain(expectedFallback);
    expect(untitledRow?.textContent).toContain(String(CRON_SOURCE_CHAT_CONTEXT.MAX_MESSAGES));
    untitled.unmount();

    // Omitted when sourceSessionId is absent or runsOn === 'cloud'.
    const noSource = render(
      <ScheduleConfirmCard
        draft={makeDraft({ sourceSessionId: null })}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(noSource.container.querySelector('[data-schedule-row="sourceChat"]')).toBeNull();
    noSource.unmount();

    const cloud = render(
      <ScheduleConfirmCard
        draft={makeDraft({}, { runsOn: 'cloud' })}
        confirming={false}
        onConfirm={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(cloud.container.querySelector('[data-schedule-row="sourceChat"]')).toBeNull();
  });
});
