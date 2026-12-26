// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../../../src/shared/contract';
import type { EnvAssistNotice } from '../../../src/shared/contract/envAssist';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { hydrateToolCallResults } from '../../../src/renderer/utils/messageHydration';
import { TurnCard } from '../../../src/renderer/components/features/chat/TurnCard';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

const SESSION = 'calendar-157s-thinking-session';
const RUN_ID = 'run-calendar-157s';
const CALL_ID = 'cal-ask-call-1';
const T0 = 1_795_200_000_000;
const PARK_AT = T0 + 5_000;
const WAIT_MS = 157_000;
const GRANT_AT = PARK_AT + WAIT_MS; // T0 + 162_000
const REPLAY_DONE_AT = GRANT_AT + 500; // T0 + 162_500
const RESUMED_NOW = GRANT_AT + 1_000; // T0 + 163_000
const COMPLETED_AT = GRANT_AT + 3_000; // T0 + 165_000

const SCHEDULE_OUTPUT = '日历事件 (1)：\n- [Work] Tomorrow design review\n  2026-12-15 10:00 -> 2026-12-15 11:00';
const FINAL_REPLY = '明天（12月15日）日历上有 1 项安排：10:00-11:00 Tomorrow design review（Work）。';

function makeNotice(overrides: Partial<EnvAssistNotice> = {}): EnvAssistNotice {
  return {
    id: `${RUN_ID}|perm_calendars|calendar`,
    sessionId: SESSION,
    runId: RUN_ID,
    class: 'perm_calendars',
    target: { id: 'calendar', labelKey: 'env.target.calendar' },
    phase: 'needs_user',
    sentenceKey: 'env.sentence.calendar',
    action: { kind: 'request_grant', labelKey: 'env.allow.calendar', payload: { pane: 'calendars' } },
    resume: { mode: 'auto' },
    updatedAt: PARK_AT,
    parkedToolCallId: CALL_ID,
    ...overrides,
  };
}

function thinkingLabel(): string {
  const digest = screen.getByTestId('thinking-digest');
  return digest.querySelector('button')?.textContent ?? digest.textContent ?? '';
}

function renderTurn(messages: Message[], isStreaming: boolean) {
  const hydrated = hydrateToolCallResults(messages);
  useSessionStore.setState({ currentSessionId: SESSION, messages: hydrated });
  const turn = projectTurns(hydrated, SESSION, isStreaming).turns[0];
  return {
    turn,
    ...render(<TurnCard turn={turn} sessionId={SESSION} forceExpanded isActiveTurn={isStreaming} isSessionProcessing={isStreaming} />),
  };
}

describe('calendar 157s perm_calendars park excludes parked wait from ThinkingDigestBanner', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useAppStore.setState({
      disclosureLevel: 'advanced',
      language: 'zh',
      processingSessionIds: new Set(),
      isProcessing: false,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    useSessionStore.setState({ currentSessionId: null, messages: [], sessions: [] });
    useAppStore.setState({ disclosureLevel: 'standard', language: 'zh', processingSessionIds: new Set(), isProcessing: false });
  });

  it('excludes the 157s parked wait on both resumed (streaming) and completed views when pre-park thinking spans the park', () => {
    vi.setSystemTime(PARK_AT);
    const parkedNotice = makeNotice({ phase: 'needs_user', updatedAt: PARK_AT });
    const preParkMessages: Message[] = [
      { id: 'u1', role: 'user', content: '明天日历上有什么安排', timestamp: T0 + 1_000 },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: T0 + 2_000,
        thinking: '先查询明天的日历安排。',
        toolCalls: [{ id: CALL_ID, name: 'calendar', arguments: { action: 'list_events', from_local: '2026-12-15 00:00', to_local: '2026-12-15 23:59' } }],
      },
      // Recovery snapshot hides the unexecuted parked tool call from turn.nodes while keeping the thinking segment.
      {
        id: 'env-notice',
        role: 'assistant',
        content: '',
        timestamp: PARK_AT,
        metadata: { envAssist: parkedNotice },
      },
      {
        id: 't1-env',
        role: 'tool',
        content: '',
        timestamp: PARK_AT,
        toolResults: [{ toolCallId: CALL_ID, success: false, error: 'waiting', metadata: { envAssist: parkedNotice } }],
      },
    ];

    // Hold the grant pending for 157 seconds before time advances to grant + auto-resume.
    act(() => {
      vi.advanceTimersByTime(WAIT_MS);
    });
    expect(Date.now()).toBe(GRANT_AT);

    // Grant lands at GRANT_AT; host resumes at REPLAY_DONE_AT and streams at RESUMED_NOW.
    // Here the parked tool call carries metadata.envAssist (so useTurnProjection drops the parked tool node),
    // leaving a1's thinking segment open across the 157s park until the resumed reply lands.
    vi.setSystemTime(RESUMED_NOW);
    const resolvedNotice = makeNotice({ phase: 'resolved', doneKey: 'env.done.calendar', updatedAt: GRANT_AT, action: undefined });
    const resumedMessages: Message[] = [
      preParkMessages[0],
      preParkMessages[1],
      { id: 'env-notice', role: 'assistant', content: '', timestamp: PARK_AT, metadata: { envAssist: resolvedNotice } },
      {
        id: 't1-env',
        role: 'tool',
        content: '',
        timestamp: PARK_AT,
        toolResults: [{ toolCallId: CALL_ID, success: false, error: 'waiting', metadata: { envAssist: resolvedNotice } }],
      },
      {
        id: 't1-replayed',
        role: 'tool',
        content: '',
        timestamp: REPLAY_DONE_AT,
        toolResults: [{ toolCallId: 'cal-resumed-2', success: true, output: SCHEDULE_OUTPUT }],
      },
    ];
    const { rerender } = renderTurn(resumedMessages, true);
    const resumedThinkingText = thinkingLabel();
    process.stdout.write(`CALENDAR_THINKING_RESUMED ${JSON.stringify({ resumedThinkingText, waitMs: WAIT_MS })}\n`);
    // Wait ends at resolvedNotice.updatedAt (GRANT_AT = T0+162_000): (163_000 - 2_000) - (162_000 - 5_000) = 4_000ms -> 4s
    expect(resumedThinkingText).toBe('正在思考… · 4s');
    expect(resumedThinkingText).not.toMatch(/15[0-9]s|16[0-9]s/);

    // Completed view at COMPLETED_AT with tomorrow's schedule returned to the user.
    vi.setSystemTime(COMPLETED_AT);
    const completedMessages: Message[] = [
      ...resumedMessages,
      { id: 'a2-final', role: 'assistant', content: FINAL_REPLY, timestamp: COMPLETED_AT },
    ];
    const hydratedCompleted = hydrateToolCallResults(completedMessages);
    useSessionStore.setState({ currentSessionId: SESSION, messages: hydratedCompleted });
    const completedTurn = projectTurns(hydratedCompleted, SESSION, false).turns[0];
    rerender(<TurnCard turn={completedTurn} sessionId={SESSION} forceExpanded isActiveTurn={false} isSessionProcessing={false} />);

    const completedThinkingText = thinkingLabel();
    const workedForText = screen.queryByRole('button', { name: /用时/ })?.textContent ?? null;
    process.stdout.write(`CALENDAR_THINKING_COMPLETED ${JSON.stringify({ completedThinkingText, workedForText, replyVisible: screen.getByText(FINAL_REPLY).textContent })}\n`);
    // Wait ended at GRANT_AT (T0+162_000, 157s park); later reply at COMPLETED_AT (T0+165_000) must not extend the park:
    // (165_000 - 2_000) - (162_000 - 5_000) = 163_000 - 157_000 = 6_000ms -> 6s (monotonically up from 4s at +163s)
    expect(completedThinkingText).toBe('思考 6s · 1 段');
    expect(completedThinkingText).not.toMatch(/15[0-9]s|16[0-9]s/);
    expect(screen.getByText(FINAL_REPLY)).toBeTruthy();

    // Delayed reply check (fresh session where completion arrives at +170s, 8s after +162s grant):
    // the 157s park stays bounded at GRANT_AT (+162s) instead of stretching to +170s.
    cleanup();
    const DELAYED_COMPLETED_AT = GRANT_AT + 8_000; // T0 + 170_000
    vi.setSystemTime(DELAYED_COMPLETED_AT);
    const delayedMessages: Message[] = [
      ...resumedMessages,
      { id: 'a2-final', role: 'assistant', content: FINAL_REPLY, timestamp: DELAYED_COMPLETED_AT },
    ];
    renderTurn(delayedMessages, false);
    const delayedThinkingText = thinkingLabel();
    process.stdout.write(`CALENDAR_THINKING_DELAYED ${JSON.stringify({ delayedThinkingText, waitMs: WAIT_MS })}\n`);
    // (170_000 - 2_000) - (162_000 - 5_000) = 168_000 - 157_000 = 11_000ms -> 11s
    expect(delayedThinkingText).toBe('思考 11s · 1 段');
  });

  it('preserves active post-resume thinking and excludes only the 157s park on a live mounted banner (observedEndedAt path)', () => {
    vi.setSystemTime(T0 + 2_000);
    const parkedNotice = makeNotice({ phase: 'needs_user', updatedAt: PARK_AT });
    const initialMessages: Message[] = [
      { id: 'u1', role: 'user', content: '明天日历上有什么安排', timestamp: T0 + 1_000 },
      { id: 'a1', role: 'assistant', content: '', timestamp: T0 + 2_000, thinking: '先查看明天的日历安排。' },
    ];
    const { rerender } = renderTurn(initialMessages, true);

    // Park at PARK_AT and wait 157 seconds while mounted.
    vi.setSystemTime(PARK_AT);
    const parkedMessages: Message[] = [
      ...initialMessages,
      { id: 'env-notice', role: 'assistant', content: '', timestamp: PARK_AT, metadata: { envAssist: parkedNotice } },
    ];
    useSessionStore.setState({ currentSessionId: SESSION, messages: hydrateToolCallResults(parkedMessages) });
    rerender(<TurnCard turn={projectTurns(hydrateToolCallResults(parkedMessages), SESSION, true).turns[0]} sessionId={SESSION} forceExpanded isActiveTurn isSessionProcessing />);

    act(() => {
      vi.advanceTimersByTime(WAIT_MS);
    });
    expect(Date.now()).toBe(GRANT_AT);

    // Resume and complete with final answer (triggers observedEndedAt in ThinkingDigestBanner useEffect).
    vi.setSystemTime(COMPLETED_AT);
    const resolvedNotice = makeNotice({ phase: 'resolved', doneKey: 'env.done.calendar', updatedAt: GRANT_AT, action: undefined });
    const doneMessages: Message[] = [
      ...initialMessages,
      { id: 'env-notice', role: 'assistant', content: '', timestamp: PARK_AT, metadata: { envAssist: resolvedNotice } },
      { id: 't1-replayed', role: 'tool', content: '', timestamp: REPLAY_DONE_AT, toolResults: [{ toolCallId: CALL_ID, success: true, output: SCHEDULE_OUTPUT }] },
      { id: 'a2-final', role: 'assistant', content: FINAL_REPLY, timestamp: COMPLETED_AT },
    ];
    const hydrated = hydrateToolCallResults(doneMessages);
    useSessionStore.setState({ currentSessionId: SESSION, messages: hydrated });
    rerender(<TurnCard turn={projectTurns(hydrated, SESSION, false).turns[0]} sessionId={SESSION} forceExpanded isActiveTurn={false} isSessionProcessing={false} />);

    const thinkingText = thinkingLabel();
    expect(thinkingText).toBe('思考 6s · 1 段');
    expect(thinkingText).not.toMatch(/15[0-9]s|16[0-9]s/);
  });

  it('excludes the 157s parked wait in PendingThinkingLine when no reasoning text has streamed yet on resume', () => {
    vi.setSystemTime(RESUMED_NOW);
    const resolvedNotice = makeNotice({ phase: 'resolved', doneKey: 'env.done.calendar', updatedAt: GRANT_AT, action: undefined });
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: '明天日历上有什么安排', timestamp: T0 + 1_000 },
      { id: 'env-notice', role: 'assistant', content: '', timestamp: PARK_AT, metadata: { envAssist: resolvedNotice } },
      { id: 't1-replayed', role: 'tool', content: '', timestamp: REPLAY_DONE_AT, toolResults: [{ toolCallId: CALL_ID, success: true, output: SCHEDULE_OUTPUT }] },
    ];
    renderTurn(messages, true);

    const pendingText = thinkingLabel();
    // (163_000 - 1_000) - (162_500 - 5_000) = 4_500ms -> ceil = 5s
    expect(pendingText).toBe('正在思考… · 5s');
    expect(pendingText).not.toMatch(/15[0-9]s|16[0-9]s/);
  });

  it('successful in-place calendar replay shows resumed and completed views with completed tool header, active duration, post-resume thinking, and English i18n parity', () => {
    const resolvedNotice = makeNotice({ phase: 'resolved', doneKey: 'env.done.calendar', updatedAt: GRANT_AT, action: undefined });
    const resumedInPlaceMessages: Message[] = [
      { id: 'u1', role: 'user', content: '明天日历上有什么安排', timestamp: T0 + 1_000 },
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        timestamp: T0 + 2_000,
        thinking: '先查询明天的日历安排。',
        toolCalls: [{ id: CALL_ID, name: 'calendar', arguments: { action: 'list_events', from_local: '2026-12-15 00:00', to_local: '2026-12-15 23:59' } }],
      },
      { id: 'env-notice', role: 'assistant', content: '', timestamp: PARK_AT, metadata: { envAssist: resolvedNotice } },
      {
        id: 't1-replayed',
        role: 'tool',
        content: '',
        timestamp: REPLAY_DONE_AT,
        toolResults: [{ toolCallId: CALL_ID, success: true, output: SCHEDULE_OUTPUT }],
      },
    ];
    vi.setSystemTime(RESUMED_NOW);
    renderTurn(resumedInPlaceMessages, true);
    const resumedInPlaceThinking = thinkingLabel();
    process.stdout.write(`CALENDAR_REPLAY_RESUMED_ZH ${JSON.stringify({ resumedInPlaceThinking })}\n`);
    expect(resumedInPlaceThinking).toBe('思考 1s · 1 段');
    cleanup();

    vi.setSystemTime(COMPLETED_AT + 2_000);
    const messages: Message[] = [
      ...resumedInPlaceMessages,
      { id: 'a2-think', role: 'assistant', content: '', timestamp: RESUMED_NOW, thinking: '整理明天的会议时间和标题。' },
      { id: 'a3-final', role: 'assistant', content: FINAL_REPLY, timestamp: COMPLETED_AT + 2_000 },
    ];

    renderTurn(messages, false);
    const zhThinking = thinkingLabel();
    const zhHeader = screen.getByTestId('tool-group-head-label').textContent ?? '';
    expect(screen.getByText(FINAL_REPLY)).toBeTruthy();
    cleanup();
    useAppStore.setState({ disclosureLevel: 'standard', language: 'zh' });
    renderTurn(messages, false);
    const zhWorked = screen.getByRole('button', { name: /用时/ }).textContent ?? '';
    process.stdout.write(`CALENDAR_REPLAY_ZH ${JSON.stringify({ zhThinking, zhHeader, zhWorked })}\n`);
    // Segment 1 (a1) ends at a1's tool_call (0ms); Segment 2 (a2-think) runs 163_000 -> 167_000 = 4s (non-overlapping, preserved!).
    expect(zhThinking).toBe('思考 4s · 2 段');
    expect(zhHeader).toBe('日历 · 查询了日程');
    expect(zhWorked).toBe('用时 8 秒');

    cleanup();
    useAppStore.setState({ disclosureLevel: 'advanced', language: 'en' });
    renderTurn(messages, false);
    const enThinking = thinkingLabel();
    const enHeader = screen.getByTestId('tool-group-head-label').textContent ?? '';
    cleanup();
    useAppStore.setState({ disclosureLevel: 'standard', language: 'en' });
    renderTurn(messages, false);
    const enWorked = screen.getByRole('button', { name: /Worked for/ }).textContent ?? '';
    process.stdout.write(`CALENDAR_REPLAY_EN ${JSON.stringify({ enThinking, enHeader, enWorked })}\n`);
    expect(enThinking).toBe('Thought for 4s · 2 segments');
    expect(enHeader).toBe('Calendar · Queried events');
    expect(enWorked).toBe('Worked for 8s');
  });

  it('guards: normal turn without park and ordinary permission notice without parkedToolCallId keep wall-clock thinking time', () => {
    vi.setSystemTime(COMPLETED_AT);
    const unparkedNotice = makeNotice({ parkedToolCallId: undefined });
    const messages: Message[] = [
      { id: 'u1', role: 'user', content: '明天日历上有什么安排', timestamp: T0 + 1_000 },
      { id: 'a1', role: 'assistant', content: '', timestamp: T0 + 2_000, thinking: '先查看明天的日历安排。' },
      { id: 'env-notice', role: 'assistant', content: '', timestamp: PARK_AT, metadata: { envAssist: unparkedNotice } },
      { id: 'a2-final', role: 'assistant', content: FINAL_REPLY, timestamp: COMPLETED_AT },
    ];
    renderTurn(messages, false);
    expect(thinkingLabel()).toBe('思考 163s · 1 段');
  });

  it('preserves earlier resume evidence before resolvedAt and falls back to resumed reply when resolution time is unknown', () => {
    // 1. Earlier assistant resume at GRANT_AT - 2_000 (155s wait) wins over a later resolvedAt timestamp.
    const earlyResumeAt = GRANT_AT - 2_000; // T0 + 160_000
    vi.setSystemTime(COMPLETED_AT);
    const resolvedNotice = makeNotice({ phase: 'resolved', doneKey: 'env.done.calendar', updatedAt: GRANT_AT, action: undefined });
    const earlierResumeMessages: Message[] = [
      { id: 'u1', role: 'user', content: '明天日历上有什么安排', timestamp: T0 + 1_000 },
      { id: 'a1', role: 'assistant', content: '', timestamp: T0 + 2_000, thinking: '先查看明天的日历安排。' },
      { id: 'env-notice', role: 'assistant', content: '', timestamp: PARK_AT, metadata: { envAssist: resolvedNotice } },
      { id: 'a2-early', role: 'assistant', content: FINAL_REPLY, timestamp: earlyResumeAt },
    ];
    renderTurn(earlierResumeMessages, false);
    // (160_000 - 2_000) - (160_000 - 5_000) = 3_000ms -> 3s (bounded by earlier resume at +160s, not +162s)
    expect(thinkingLabel()).toBe('思考 3s · 1 段');
    cleanup();

    // 2. Unknown resolution time (phase: 'needs_user', updatedAt === PARK_AT) falls back to resumed assistant timestamp.
    const unresolvedNotice = makeNotice({ phase: 'needs_user', updatedAt: PARK_AT });
    const unknownResolutionMessages: Message[] = [
      { id: 'u1', role: 'user', content: '明天日历上有什么安排', timestamp: T0 + 1_000 },
      { id: 'a1', role: 'assistant', content: '', timestamp: T0 + 2_000, thinking: '先查看明天的日历安排。' },
      { id: 'env-notice', role: 'assistant', content: '', timestamp: PARK_AT, metadata: { envAssist: unresolvedNotice } },
      { id: 'a2-final', role: 'assistant', content: FINAL_REPLY, timestamp: COMPLETED_AT },
    ];
    renderTurn(unknownResolutionMessages, false);
    // Wait falls back to [PARK_AT, COMPLETED_AT]: (165_000 - 2_000) - (165_000 - 5_000) = 3_000ms -> 3s
    expect(thinkingLabel()).toBe('思考 3s · 1 段');
  });
});
